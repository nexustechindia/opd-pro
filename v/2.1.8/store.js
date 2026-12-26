// Where the records live on the iPhone (docs/IPHONE.md, "The store"). Python sees an ordinary folder; behind it are three files
// in the app's own storage (OPFS): records.pack, the contents in pieces of 64 KB, and index-a / index-b, which say which piece
// belongs where. The rules that keep the records safe:
//   1. A piece the last index speaks of is never written over: a change goes to a free place.
//   2. commit() writes the changed pieces, flushes them, and only then writes the new index, over the OLDER of the two, with a
//      checksum. Cut short at any moment, the newest whole index still describes whole files: all of a save, or none of it.
//   3. Every piece has a checksum, looked at when it is read.
// Only what is in use is held in memory, so many reports and photos do no harm. The files stay open while the app runs, so a
// second window cannot open the same records.
export const PIECE = 65536;
const MOST_HELD = 512;       // pieces kept in memory: 32 MB
const MARK = 0x4f504449;     // "OPDI"
const HEAD = 12;             // mark, length, checksum
const EIO = 29, ENOENT = 44, EINVAL = 28, ENOTEMPTY = 55, ENOSPC = 51;

const TABLE = new Uint32Array(256).map((_zero, number) => {
  let value = number;
  for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value >>> 0;
});
export function checksum(bytes) {
  let value = 0xffffffff;
  for (let at = 0; at < bytes.length; at += 1) value = TABLE[(value ^ bytes[at]) & 255] ^ (value >>> 8);
  return (value ^ 0xffffffff) >>> 0;
}

function readIndex(handle) {
  const size = handle.getSize();
  if (size < HEAD) return null;
  const head = new DataView(new ArrayBuffer(HEAD));
  handle.read(new Uint8Array(head.buffer), { at: 0 });
  const length = head.getUint32(4);
  if (head.getUint32(0) !== MARK || length > size - HEAD) return null;
  const body = new Uint8Array(length);
  if (handle.read(body, { at: HEAD }) !== length || checksum(body) !== head.getUint32(8)) return null;
  try { return JSON.parse(new TextDecoder().decode(body)); } catch { return null; }
}

// pack, first, second: files opened for reading and writing at once (FileSystemSyncAccessHandle, or the tests' stand-ins).
export class Store {
  constructor(FS, pack, first, second) {
    Object.assign(this, { FS, pack, slots: [first, second], held: new Map(), touched: false, left: [] });
    const found = [readIndex(first), readIndex(second)];
    const newest = (found[0] ? found[0].seq : 0) >= (found[1] ? found[1].seq : 0) ? 0 : 1;
    this.index = found[newest];
    this.next = this.index ? 1 - newest : 0;
    this.seq = this.index ? this.index.seq : 0;
    // Both written once and both unreadable: never start empty over somebody's records. (Only one written and unreadable is
    // the very first save cut short: nothing was kept yet.)
    if (!this.index && first.getSize() > 0 && second.getSize() > 0) throw new Error("STORE_DAMAGED");
    this.free = [];
    this.top = 0;
    this.kept = new Set();
    this.makeOps();
  }

  get isNew() { return !this.index; }

  error(code) { return new this.FS.ErrnoError(code); }

  // --- the folder as Python sees it ---

  makeOps() {
    const store = this, { FS } = this;
    const now = () => Date.now();
    const attributes = (node) => {
      const size = FS.isDir(node.mode) ? 4096 : node.size;
      return { dev: 1, ino: node.id, mode: node.mode, nlink: 1, uid: 0, gid: 0, rdev: 0, size, atime: new Date(node.atime),
        mtime: new Date(node.mtime), ctime: new Date(node.ctime), blksize: 4096, blocks: Math.ceil(size / 4096) };
    };
    const set = (node, given) => {
      for (const key of ["mode", "atime", "mtime", "ctime"]) if (given[key] != null) node[key] = Number(given[key]);
      if (given.size !== undefined) store.resize(node, given.size);
      store.touched = true;
    };
    const changed = (folder) => { folder.mtime = now(); folder.ctime = folder.mtime; store.touched = true; };
    const seek = (stream, offset, whence) => {
      const position = offset + (whence === 1 ? stream.position : whence === 2 && FS.isFile(stream.node.mode) ? stream.node.size : 0);
      if (position < 0) throw store.error(EINVAL);
      return position;
    };
    this.folderOps = {
      node: {
        getattr: attributes, setattr: set,
        lookup() { throw store.error(ENOENT); },
        mknod(parent, name, mode) { const node = store.node(parent, name, mode); changed(parent); return node; },
        rename(node, folder, name) {
          const there = folder.contents[name];
          if (there && there !== node) {
            if (FS.isDir(there.mode) && Object.keys(there.contents).length) throw store.error(ENOTEMPTY);
            FS.hashRemoveNode(there);
            if (FS.isFile(there.mode)) store.left.push(there);
          }
          delete node.parent.contents[node.name];
          changed(node.parent);
          folder.contents[name] = node;
          node.name = name;
          changed(folder);
        },
        unlink(parent, name) {
          store.left.push(parent.contents[name]);  // it may still be open: its pieces stay until it is closed
          delete parent.contents[name];
          changed(parent);
        },
        rmdir(parent, name) {
          if (Object.keys(parent.contents[name].contents).length) throw store.error(ENOTEMPTY);
          delete parent.contents[name];
          changed(parent);
        },
        readdir: (node) => [".", "..", ...Object.keys(node.contents)],
      },
      stream: { llseek: seek },
    };
    this.fileOps = {
      node: { getattr: attributes, setattr: set },
      stream: {
        llseek: seek,
        read: (stream, buffer, offset, length, position) => store.read(stream.node, buffer, offset, length, position),
        write(stream, buffer, offset, length, position) {
          store.write(stream.node, buffer, offset, length, position);
          stream.node.mtime = now();
          stream.node.ctime = stream.node.mtime;
          return length;
        },
        // SQLite shares one small file (-shm) in memory while a database is open. Emscripten's own way makes the room for it.
        mmap(stream, length, position, prot, flags) {
          const contents = new Uint8Array(length);
          store.read(stream.node, contents, 0, length, position);
          const whole = new Uint8Array(position + length);
          whole.set(contents, position);
          return FS.filesystems.MEMFS.stream_ops.mmap({ node: { mode: stream.node.mode, contents: whole } }, length, position, prot, flags);
        },
        msync(stream, buffer, offset, length) { store.write(stream.node, buffer, 0, length, offset); return 0; },
      },
    };
    this.type = { mount: () => store.tree() };
  }

  node(parent, name, mode) {
    const { FS } = this;
    const node = FS.createNode(parent, name, mode, 0);
    const ops = FS.isDir(mode) ? this.folderOps : this.fileOps;
    node.node_ops = ops.node;
    node.stream_ops = ops.stream;
    if (FS.isDir(mode)) node.contents = {};
    else Object.assign(node, { size: 0, pieces: [], sums: [] });
    node.atime = Date.now();
    node.mtime = node.atime;
    node.ctime = node.atime;
    if (parent && parent !== node) parent.contents[name] = node;
    return node;
  }

  tree() {  // what the index describes, as a folder
    const root = this.node(null, "/", 0o40777);
    this.root = root;
    const folderOf = (path) => path.split("/").slice(0, -1).reduce((folder, name) => folder.contents[name], root);
    const last = (path) => path.slice(path.lastIndexOf("/") + 1);
    for (const path of this.index ? this.index.folders : []) this.node(folderOf(path), last(path), 0o40777);
    for (const [path, size, mtime, pieces, sums] of this.index ? this.index.files : []) {
      const node = this.node(folderOf(path), last(path), 0o100666);
      Object.assign(node, { size, mtime, ctime: mtime, pieces, sums });
    }
    this.countPieces();
    this.touched = false;
    return root;
  }

  // --- pieces ---

  piece(node, at, whole) {  // whole: it is about to be written over from end to end, so what was there is not read
    const key = `${node.id}:${at}`;
    let one = this.held.get(key);
    if (one) this.held.delete(key);
    else {
      one = { node, at, bytes: new Uint8Array(PIECE), changed: false };
      const place = node.pieces[at];
      if (place !== undefined && place >= 0 && !whole) {
        const got = this.pack.read(one.bytes, { at: place * PIECE });
        if (got !== PIECE || checksum(one.bytes) !== node.sums[at]) throw this.error(EIO);
      }
    }
    this.held.set(key, one);  // the last used last
    if (this.held.size > MOST_HELD) {
      const [oldest, gone] = this.held.entries().next().value;
      if (gone.changed) this.put(gone);  // to a free place: the index does not know it yet
      this.held.delete(oldest);
    }
    return one;
  }

  put(one) {
    const { node, at } = one;
    const place = this.free.length ? this.free.pop() : this.top++;
    let wrote = 0;
    try { wrote = this.pack.write(one.bytes, { at: place * PIECE }); } catch { /* no room: said to Python below */ }
    if (wrote !== PIECE) { this.free.push(place); throw this.error(ENOSPC); }
    this.release(node.pieces[at]);  // only now: until the new one is down, the old one holds
    while (node.pieces.length < at) { node.pieces.push(-1); node.sums.push(0); }
    node.pieces[at] = place;
    node.sums[at] = checksum(one.bytes);
    one.changed = false;
  }

  release(place) {
    if (place !== undefined && place >= 0 && !this.kept.has(place)) this.free.push(place);
  }

  read(node, buffer, offset, length, position) {
    if (position >= node.size) return 0;
    const wanted = Math.min(length, node.size - position);
    const out = new Uint8Array(buffer.buffer, buffer.byteOffset + offset, wanted);
    for (let done = 0; done < wanted;) {
      const at = Math.floor((position + done) / PIECE), from = (position + done) % PIECE;
      const part = Math.min(PIECE - from, wanted - done);
      out.set(this.piece(node, at).bytes.subarray(from, from + part), done);
      done += part;
    }
    return wanted;
  }

  write(node, buffer, offset, length, position) {
    if (!length) return;
    const given = new Uint8Array(buffer.buffer, buffer.byteOffset + offset, length);
    for (let done = 0; done < length;) {
      const at = Math.floor((position + done) / PIECE), from = (position + done) % PIECE;
      const part = Math.min(PIECE - from, length - done);
      const one = this.piece(node, at, part === PIECE);
      one.bytes.set(given.subarray(done, done + part), from);
      one.changed = true;
      done += part;
    }
    node.size = Math.max(node.size, position + length);
    this.touched = true;
  }

  resize(node, size) {
    if (size < node.size) {
      const count = Math.ceil(size / PIECE);
      for (const place of node.pieces.splice(count)) this.release(place);
      node.sums.length = Math.min(node.sums.length, count);
      for (const [key, one] of this.held) if (one.node === node && one.at >= count) this.held.delete(key);
      if (size % PIECE) {  // what stood after the new end must not come back when the file grows again
        const one = this.piece(node, count - 1);
        one.bytes.fill(0, size % PIECE);
        one.changed = true;
      }
    }
    node.size = size;
    this.touched = true;
  }

  // --- keeping it ---

  describe() {
    const folders = [], files = [];
    const walk = (folder, before) => {
      for (const [name, node] of Object.entries(folder.contents)) {
        const path = before + name;
        if (this.FS.isDir(node.mode)) { folders.push(path); walk(node, `${path}/`); }
        else files.push([path, node.size, node.mtime, node.pieces, node.sums]);
      }
    };
    walk(this.root, "");
    return { folders, files };
  }

  countPieces(files = this.describe().files) {
    this.kept = new Set();
    const used = new Set();
    for (const [, , , pieces] of files) for (const place of pieces) if (place >= 0) { this.kept.add(place); used.add(place); }
    this.left = this.left.filter((node) => this.FS.streams.some((stream) => stream && stream.node === node));
    for (const node of this.left) for (const place of node.pieces) if (place >= 0) used.add(place);
    this.top = 0;
    for (const place of used) this.top = Math.max(this.top, place + 1);
    this.free = [];
    for (let place = this.top - 1; place >= 0; place -= 1) if (!used.has(place)) this.free.push(place);
  }

  // All changes since the last commit, kept together. Returns whether there were any. Throws when the device has no room; the
  // last index then still stands, and the next commit tries everything again.
  commit() {
    if (!this.touched) return false;
    for (const one of this.held.values()) if (one.changed) this.put(one);
    this.pack.flush();
    const { folders, files } = this.describe();
    const body = new TextEncoder().encode(JSON.stringify({ seq: this.seq + 1, folders, files }));
    const all = new Uint8Array(HEAD + body.length);
    const head = new DataView(all.buffer);
    head.setUint32(0, MARK);
    head.setUint32(4, body.length);
    head.setUint32(8, checksum(body));
    all.set(body, HEAD);
    const slot = this.slots[this.next];
    if (slot.write(all, { at: 0 }) !== all.length) throw this.error(EIO);
    slot.flush();
    this.seq += 1;
    this.index = { seq: this.seq };
    this.next = 1 - this.next;
    this.touched = false;
    this.countPieces(files);
    return true;
  }
}

// The store in the app's own storage. A window closed a moment ago may still hold the files: wait for it a little.
export async function openStore(FS, name) {
  const root = await navigator.storage.getDirectory();
  const folder = await root.getDirectoryHandle(name, { create: true });
  const open = async (file) => {
    const handle = await folder.getFileHandle(file, { create: true });
    for (let tries = 0; ; tries += 1) {
      try { return await handle.createSyncAccessHandle(); } catch (problem) {
        if (problem.name !== "NoModificationAllowedError" && problem.name !== "InvalidStateError") throw problem;
        if (tries >= 40) throw new Error("STORE_IN_USE");
        await new Promise((done) => { setTimeout(done, 200); });
      }
    }
  };
  return new Store(FS, await open("records.pack"), await open("index-a"), await open("index-b"));
}
