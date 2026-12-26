"use strict";
// The backup in one file that the doctor chose once, as a rule in Google Drive (the owner, 26 Dec 2026: "the automatic backup would save
// directly to google drive"). Android only. A web app may write to a chosen file again without a question until it is closed; after that
// Chrome asks once more (tried on the owner's phone: docs/ANDROID-WEB-APP.md). So the doctor taps once a day, and as long as the app then
// stays open it writes by itself (shell.js, keepByItself). Always the same file, with the records in it; what it is and how it went are
// kept here, because only the browser can keep the right to a file.
//
// Chrome empties a file the moment it is chosen, before the app can look into it. So an older backup must never be chosen here: the
// name offered is another one, and the words beside the button say so.
const Place = (() => {
  const RIGHTS = { mode: "readwrite" };  // asked for together: a file that may only be written cannot be read back
  const NAME = "OPDNova phone backup.opdpro";
  const MB_AN_HOUR = 10;                 // what the app sends by itself at most over the phone's own internet
  const MINUTE = 60000;
  const can = Boolean(window.showSaveFilePicker);
  let one = {};  // handle, name, at, size, patients (in the file), held (not by itself until the doctor's next tap), problem, tried

  async function stored(mode, doing) {
    const db = await new Promise((done, fail) => {
      const asked = indexedDB.open("opdpro-place", 1);
      asked.onupgradeneeded = () => asked.result.createObjectStore("one");
      asked.onsuccess = () => done(asked.result);
      asked.onerror = () => fail(asked.error);
    });
    try {
      const asked = doing(db.transaction("one", mode).objectStore("one"));
      return await new Promise((done, fail) => { asked.onsuccess = () => done(asked.result); asked.onerror = () => fail(asked.error); });
    } finally { db.close(); }
  }
  const ready = can ? stored("readonly", (box) => box.get("place")).then((found) => { one = found || {}; }, () => {}) : Promise.resolve();
  async function keep(changes) {
    one = { ...one, ...changes };
    await stored("readwrite", (box) => box.put(one, "place"));
  }

  return {
    can, ready,
    get chosen() { return Boolean(one.handle); },
    get byItself() { return Boolean(one.handle && one.at && !one.held); },
    get patients() { return one.patients || 0; },
    about: () => ({ chosen: Boolean(one.handle), name: one.name || "", at: one.at || 0, size: one.size || 0, held: one.held || "", problem: one.problem || "" }),
    keep,

    async choose() {  // true when the doctor chose one. The one before is only forgotten then; its file stays as it is
      let handle;
      try { handle = await window.showSaveFilePicker({ suggestedName: NAME }); } catch (problem) {
        if (problem.name === "AbortError") return false;
        throw problem;
      }
      one = {};
      await keep({ handle, name: handle.name });
      return true;
    },
    // ask: with a tap just before it, for then Chrome may put its question.
    async allowed(ask = false) {
      if (!one.handle) return false;
      if (await one.handle.queryPermission(RIGHTS) === "granted") return true;
      return ask && await one.handle.requestPermission(RIGHTS) === "granted";
    },
    // By itself never sooner than this. A file under 1 MB (some thousand visits) at any time: until 26 Dec 2026 it was not sooner than two
    // minutes after the last one, and what the owner wrote in those two minutes never came into the file. A bigger one after 6 minutes for
    // each MB, on Wi-Fi after ten at most. And some minutes after a try that did not work.
    notBefore() {
      const megabytes = (one.size || 0) / 1048576;
      const wifi = Boolean(navigator.connection && navigator.connection.type === "wifi");
      const minutes = megabytes < 1 ? 0 : Math.min(megabytes * (60 / MB_AN_HOUR), wifi ? 10 : Infinity);
      return Math.max((one.at || 0) + minutes * MINUTE, (one.tried || 0) + (megabytes < 1 ? 1 : 10) * MINUTE);
    },

    async write(content, patients) {
      const out = await one.handle.createWritable();  // beside the file: only close() puts it in its place
      try { await out.write(content); } catch (problem) { await out.abort().catch(() => {}); throw problem; }
      await out.close();
      const there = await one.handle.getFile();
      if (there.size !== content.size && (await there.arrayBuffer()).byteLength !== content.size) throw new Error("SHORT");
      await keep({ at: Date.now(), size: content.size, patients, held: "", problem: "", tried: 0 });
    },
    // In words for the doctor. The place is kept: Google Drive may only have hiccuped, and choosing anew would make a second file there.
    async failed(problem) {
      const words = /^(NotFound|InvalidState)Error$/.test(problem.name) ? "The backup file was not found in its place. Try once more, or choose another place."
        : problem.name === "QuotaExceededError" ? "There is no room left in that place."
          : problem.name === "NotAllowedError" ? "Chrome did not allow it. Tap once more, and allow it when Chrome asks."
            : "The backup could not be saved there. Is the phone connected to the internet? Try once more.";
      await keep({ problem: words, tried: Date.now() });
      return words;
    },
    async stop() {
      one = {};
      await stored("readwrite", (box) => box.delete("place"));
    },
  };
})();
