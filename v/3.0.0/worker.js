// Python and the program, away from the screen (docs/IPHONE.md). One thing at a time, in the order it was asked.
// What a request changed is kept on the device (store.js) BEFORE the page is told it was saved.
import { openStore } from "./store.js";

const BASE = new URL("./", self.location.href);
const DATA = "/data";
const PART = 1 << 20;
let program = null, py = null, store = null, config = null, line = Promise.resolve();
// No answer of the internet is waited for longer: a phone can be "connected" where nothing comes through.
const soon = () => AbortSignal.timeout(20000);
const say = (kind, more) => self.postMessage({ kind, ...more });
const words = (problem) => String((problem && problem.message) || problem).slice(-1500);
const NO_ROOM = "This could not be kept: the device has no free room. Keep OPDNova open, free some room, then save once more.";

async function start() {
  const began = performance.now();
  const get = async (name) => {
    const answer = await fetch(new URL(name, BASE));
    if (!answer.ok) throw new Error(`${name}: ${answer.status}`);
    return answer;
  };
  config = await (await get("config.json")).json();
  const packs = Promise.all(["program.zip", "medicines.zip"].map(async (name) => (await get(name)).arrayBuffer()));
  packs.catch(() => {});  // said below, where it is waited for
  say("step", { name: "Starting" });
  const { loadPyodide } = await import(new URL("py/pyodide.mjs", BASE).href);
  py = await loadPyodide({ indexURL: new URL("py/", BASE).href });
  const [code, medicines] = await packs;
  say("step", { name: "Preparing the medicines" });
  py.unpackArchive(code, "zip", { extractDir: "/program" });
  py.unpackArchive(medicines, "zip", { extractDir: "/medicines" });
  say("step", { name: "Opening the records" });
  store = await openStore(py.FS, config.test ? "opdpro-test" : "opdpro");
  py.FS.mkdirTree(DATA);
  py.FS.mount(store.type, {}, DATA);
  py.runPython("import sys; sys.path.insert(0, '/program')");
  program = py.pyimport("clinic_iphone.start");
  program.start.callKwargs({ data_dir: DATA, prefix: `${BASE.pathname}p`, bridge: `${BASE.pathname}bridge.js`,
    catalogue: "/medicines/medicine_catalogue.db", search_index: "/medicines/medicine_search.bin",
    on_android: /Android/.test(self.navigator.userAgent) || Boolean(self.navigator.userAgentData && self.navigator.userAgentData.platform === "Android"),
    starter_setup: "/medicines/starter_setup.db", demo_clinic: config.test ? "/medicines/clinic_demo.db" : "", app_version: config.version, test_until: config.until || "" });
  store.commit();
  say("ready", { ms: Math.round(performance.now() - began), memory: py._module.HEAP8.length, version: config.version });
}

// --- a page, or something a page sent ---

const plain = (text) => new TextEncoder().encode(text).buffer;

async function answer(request, port) {
  let given = null;
  try {
    const began = performance.now();
    const url = new URL(request.url);
    const headers = py.toPy(request.headers);
    const bytes = py.toPy(new Uint8Array(request.body || 0));
    const body = bytes.tobytes();
    const result = program.handle(request.method, url.pathname, url.search.slice(1), headers, body);
    const [status, list, page] = result.toJs();
    for (const one of [result, headers, bytes, body]) if (one && one.destroy) one.destroy();
    given = { status, headers: list, body: page.slice().buffer };
    try { store.commit(); } catch (problem) {
      say("problem", { text: `Keeping: ${words(problem)}` });
      const page = request.mode === "navigate";
      given = { status: 507, headers: [["Content-Type", page ? "text/plain; charset=utf-8" : "application/json"]],
        body: plain(page ? NO_ROOM : JSON.stringify({ error: NO_ROOM })) };
    }
    say("asked", { method: request.method, path: url.pathname, status, ms: Math.round(performance.now() - began), memory: py._module.HEAP8.length });
  } catch (problem) {
    say("problem", { text: words(problem) });
    given = { status: 500, headers: [["Content-Type", "text/plain; charset=utf-8"]],
      body: plain("OPDNova could not answer. Close it, open it again and try once more.") };
  }
  port.postMessage(given, [given.body]);
}

// --- files in and out: backups (shell.js) ---

const inData = (path) => {
  if (!/^[\w .()-]+(\/[\w .()-]+)*$/.test(path) || path.includes("..")) throw new Error("No such file.");
  return `${DATA}/${path}`;
};
function asBlob(at) {
  const { size } = py.FS.stat(at);
  const stream = py.FS.open(at, "r");
  const parts = [];
  try {
    for (let done = 0; done < size;) {
      const part = new Uint8Array(Math.min(PART, size - done));
      const got = py.FS.read(stream, part, 0, part.length, done);
      if (got !== part.length) throw new Error("The file could not be read.");
      parts.push(new Blob([part]));
      done += got;
    }
  } finally { py.FS.close(stream); }
  return new Blob(parts, { type: "application/octet-stream" });
}
const doings = {
  // A file of the program's own folder as a Blob, read in parts so that a large one does no harm.
  takeOut({ path, remove }) {
    const at = inData(path);
    const content = asBlob(at);
    if (remove) { py.FS.unlink(at); store.commit(); }
    return content;
  },
  async putIn({ path, file }) {
    const at = inData(path);
    py.FS.mkdirTree(at.slice(0, at.lastIndexOf("/")));
    const stream = py.FS.open(at, "w");
    try {
      for (let done = 0; done < file.size;) {
        const part = new Uint8Array(await file.slice(done, done + PART).arrayBuffer());
        if (!part.length) throw new Error("The file could not be read.");
        py.FS.write(stream, part, 0, part.length, done);
        done += part.length;
      }
    } finally { py.FS.close(stream); }
    store.commit();
    return file.size;
  },
  // The backup file for the place chosen once, a step at a time (clinic_iphone/in_steps.py). Each step stands in the line behind what
  // the doctor asked for meanwhile. byItself: and when somebody opens pages, it waits until they stop; after a minute of that it
  // gives up (null) and is done another time.
  async backupInSteps({ byItself }) {
    const inLine = (work) => new Promise((done, fail) => { line = line.then(() => { try { done(work()); } catch (problem) { fail(problem); } }); });
    lastAsked = -ALONE;  // only who comes from here on: it begins at once, for the app may be swiped away in a moment
    try {
      await inLine(() => program.file_begin());
      let made = "", waited = 0;
      while (!made) {
        await new Promise((done) => setTimeout(done));  // only now does the worker hear what was asked meanwhile
        while (byItself && performance.now() - lastAsked < ALONE) {
          if (waited > 60000) return null;
          await new Promise((done) => setTimeout(done, 250));
          waited += 250;
        }
        made = await inLine(() => program.file_step());
      }
      return await inLine(() => asBlob(made));
    } finally { await inLine(() => program.file_drop()); }
  },
  tick() {  // now and then while the app is open: the device's own backup when one is due
    const made = program.tick();
    store.commit();
    return made;
  },

  // --- updates (updates.py checks the signature; only whole, checked files are taken) ---

  async look() {
    let found = new Uint8Array(0), problem = "";
    try {
      const fresh = await fetch(new URL(`iphone.json?look=${Date.now()}`, BASE), { cache: "no-store", signal: soon() });
      if (!fresh.ok) throw new Error(String(fresh.status));
      found = new Uint8Array(await fresh.arrayBuffer());
    } catch { problem = "offline"; }
    const given = py.toPy(found);
    const bytes = given.tobytes();
    const state = program.looked(bytes, problem);
    for (const one of [given, bytes]) if (one && one.destroy) one.destroy();
    store.commit();
    return JSON.parse(state);
  },
  // Once a day: whether the owner has taken this copy's key back. Whatever cannot be reached or read changes nothing.
  // The app's own page is asked for the date with it, and each time while the licence waits for the right one.
  async lookAtKeys() {
    const address = program.blocked_address();
    if (address || program.date_wrong()) await tellDay();
    if (!address) return false;
    const fresh = await fetch(address, { cache: "no-store", signal: soon() });
    if (!fresh.ok) return false;
    const given = py.toPy(new Uint8Array(await fresh.arrayBuffer()));
    const bytes = given.tobytes();
    const good = program.blocked_looked(bytes);
    for (const one of [given, bytes]) if (one && one.destroy) one.destroy();
    store.commit();
    return good;
  },
  async getUpdate() {
    const manifest = JSON.parse(program.update_manifest());
    if (!manifest) throw new Error("Check for updates first.");
    await takeVersion(manifest, (done) => say("update-progress", { done, total: manifest.size }));
    return manifest.version;
  },
};

// The day as the app's own page tells it: every answer from there carries the date (clinic/free_days.py).
async function tellDay() {
  const answer = await fetch(new URL(`iphone.json?day=${Date.now()}`, BASE), { cache: "no-store", signal: soon() }).catch(() => null);
  const told = answer && answer.headers.get("Date");
  if (told) { program.internet_day(told); store.commit(); }
}

// The files of one version into a cache of its own. A file this device has already, in any version, is not fetched again.
async function takeVersion(manifest, progress) {
  const hex = async (bytes) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((one) => one.toString(16).padStart(2, "0")).join("");
  const good = async (bytes, { size, sha256 }) => bytes.byteLength === size && await hex(bytes) === sha256;
  const cache = await caches.open(`opdpro-v${manifest.version}`);
  const others = [];
  for (const key of await caches.keys()) if (key.startsWith("opdpro-v")) others.push(await caches.open(key));
  let done = 0;
  for (const [name, file] of Object.entries(manifest.files)) {
    const address = new URL(name, BASE).href;
    let bytes = null, type = "";
    for (const from of [cache, ...others]) {
      const have = await from.match(address);
      const content = have && await have.arrayBuffer();
      if (content && await good(content, file)) { bytes = content; type = have.headers.get("Content-Type"); break; }
    }
    if (!bytes) {
      const fresh = await fetch(new URL(file.at, BASE), { cache: "no-store" }).catch(() => null);
      if (!fresh || !fresh.ok) throw new Error("The download stopped. Check the internet connection, then press Download to go on.");
      bytes = await fresh.arrayBuffer();
      type = fresh.headers.get("Content-Type");
      if (!await good(bytes, file)) throw new Error("The downloaded update is not exactly the one published. Try again in ten minutes.");
    }
    await cache.put(address, new Response(bytes, { headers: { "Content-Type": type || "application/octet-stream", "Content-Length": String(file.size) } }));
    done += file.size;
    progress(done);
  }
  await cache.put(new URL("installed.json", BASE).href, new Response(JSON.stringify(manifest)));  // last: the version is whole
}

const ALONE = 2000;
let lastAsked = -ALONE;
const ready = start();
ready.catch((problem) => say("failed", { text: words(problem) }));
self.onmessage = ({ data, ports: [port] }) => {
  if (data.request) {
    lastAsked = performance.now();
    line = line.then(() => ready).then(() => answer(data.request, port)).catch(() => port.postMessage({ status: 503, headers: [], body: null }));
    return;
  }
  const work = () => ready.then(() => doings[data.doing](data))
    .then((result) => port.postMessage({ result }), (problem) => port.postMessage({ problem: words(problem) }));
  // What asks the internet goes on beside the doctor's work: in the line, every page waited for its answer (26 Dec 2026: 11 seconds
  // on a phone that was connected to nothing). What Python does for it is done in one go, so nothing comes in between.
  if (["getUpdate", "look", "lookAtKeys", "backupInSteps"].includes(data.doing)) work(); else line = line.then(work);
};
