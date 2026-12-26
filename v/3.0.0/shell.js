"use strict";
// The app's own window on an iPhone or iPad (docs/IPHONE.md): it starts the program (worker.js), shows its pages in a frame,
// and does what a page asks of the device (bridge.js): PDFs, WhatsApp, printing, backup files, updates.
const $ = (id) => document.getElementById(id);
const frame = $("app");
const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
// Android (26 Dec 2026, docs/ANDROID-WEB-APP.md): the same app in Chrome there. What differs is asked by this one word.
const android = /Android/.test(navigator.userAgent) || Boolean(navigator.userAgentData && navigator.userAgentData.platform === "Android");
document.documentElement.classList.toggle("android", android);
// Light or dark, as chosen in the program (clinic_phone/static/theme.js); its pages tell this window by the store they share.
const wear = () => { document.documentElement.dataset.theme = localStorage.getItem("opdnova-theme") === "dark" ? "dark" : "light"; };
wear();
window.addEventListener("storage", wear);
const ANDROID_OPEN = "yes" === "yes";  // whether the app starts on Android at all (tools/make_app.py)
const COUNTS = "https://github.com/nexustechindia/opd-pro/releases/download/iphone/";  // the app's place on GitHub, whose own download counts tell how many installed it; "" in a test copy
const onThisPc = /^(localhost|127\.0\.0\.1)$/.test(window.location.hostname);
const local = onThisPc || !COUNTS;  // this PC's own tests, and a test copy, which ends by itself
// A phone's own Chrome knows these two; a PC's browser that only calls itself a phone does not (docs/ARCHITECTURE.md, 17).
const phone = android && (local || "NDEFReader" in window || "ContactsManager" in window);
const inside = /; wv\)|FBAN|FBAV|Instagram|LinkedInApp/.test(navigator.userAgent);  // a page opened inside WhatsApp, Instagram and the like
// On Android the app belongs in Google's own Chrome. Many Samsung phones open a link in Samsung Internet, which can install it too: there
// a prescription was "copied", and nothing came to WhatsApp (the owner, 26 Dec 2026, a Galaxy S23 Ultra; in Chrome on it all was right).
const brands = ((navigator.userAgentData && navigator.userAgentData.brands) || []).map((one) => one.brand);
const other = /Firefox|OPR\/|SamsungBrowser/.test(navigator.userAgent) || (android && (!phone || (!onThisPc && !brands.includes("Google Chrome"))));
const TICK_MINUTES = 5;
const facts = {};
let worker = null, config = {}, progressOf = null, runs = false;

const wait = (ms) => new Promise((done) => { setTimeout(done, ms); });
const show = (id, text) => { $(id).textContent = text; };
const note = (name, value) => { facts[name] = value; };

// --- the worker ---

function ask(doing, more) {  // one of the worker's doings; its answer, or an Error whose words can be shown
  return new Promise((done, fail) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = ({ data }) => (data.problem ? fail(new Error(data.problem)) : done(data.result));
    worker.postMessage({ doing, ...more }, [channel.port2]);
  });
}
function askBetween(message) {  // the service worker
  return new Promise((done, fail) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = ({ data }) => (data.problem ? fail(new Error(data.problem)) : done(data.result));
    navigator.serviceWorker.controller.postMessage(message, [channel.port2]);
  });
}
const program = async (path, content) => {  // a question of the window's own to the program, from the page it shows
  const page = frame.contentWindow;
  const token = page.document.querySelector('meta[name="csrf-token"]');
  const answer = await page.fetch(new URL(`p/${path}`, location.href).pathname, content === undefined ? {} : {
    method: "POST", headers: { "Content-Type": "application/json", "X-CSRF-Token": token ? token.content : "" }, body: JSON.stringify(content) });
  if (!answer.ok) throw new Error(String(answer.status));
  return answer.json();
};

const WORDS = {
  STORE_IN_USE: "OPDNova is open in another window. Close that one, then open this again.",
  STORE_DAMAGED: "The records on this device could not be read. Do not remove the app: send this screen to your software provider first.",
};
function heard({ data }) {
  if (data.kind === "step") show("start-text", `${data.name}…`);
  else if (data.kind === "update-progress" && progressOf) progressOf(data.done, data.total);
  else if (data.kind === "ready") {
    note("Start", `${(data.ms / 1000).toFixed(1)} s`);
    note("Memory", `${Math.round(data.memory / 1048576)} MB`);
    running(data.version);
  } else if (data.kind === "asked") {
    note("Last page", `${data.ms} ms`);
    note("Memory", `${Math.round(data.memory / 1048576)} MB`);
  } else if (data.kind === "problem") note("Problem", data.text);
  else if (data.kind === "failed") stopped(data.text);
}
function stopped(text) {
  runs = false;
  listen();
  note("Problem", text);
  console.error(text);
  const known = Object.keys(WORDS).find((name) => text.includes(name));
  $("starting").hidden = false;
  $("start-meter").hidden = true;
  show("start-text", known ? WORDS[known] : "OPDNova could not start. Close it and open it again. Your records are not touched.");
  $("start-again").hidden = false;
  $("start-send").hidden = Boolean(known && known === "STORE_IN_USE");
}

// --- what a page asks of the device (bridge.js) ---

// Everything that opens iOS's own window needs a tap just before it. When the work took longer than iOS waits for, one more.
function tapFor(words, label, go) {
  show("ready-text", words);
  show("ready-go", label);
  $("ready").hidden = false;
  $("ready-go").onclick = () => { $("ready").hidden = true; go(); };
}
$("ready-shut").onclick = () => { $("ready").hidden = true; };

function toDownloads(file, tell, words = "Saved in Downloads.") {
  const link = Object.assign(document.createElement("a"), { href: URL.createObjectURL(file), download: file.name });
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(link.href), 120000);
  tell(words, false);
  return true;
}
// Android's own window for a place to save, with Google Drive in it. Chrome shares no .opdpro file, though canShare says it does.
async function toAPlace(file, tell) {
  if (!window.showSaveFilePicker) return toDownloads(file, tell, "Saved in Downloads. From the Files app you can share it to Google Drive.");
  try {
    const place = await window.showSaveFilePicker({ suggestedName: file.name });
    const out = await place.createWritable();
    await out.write(file);
    await out.close();
    const kept = await place.getFile().catch(() => null);
    if (kept && kept.size !== file.size) throw new Error("SHORT");
    tell("Backup saved.", false);
    return true;
  } catch (problem) {
    if (problem.name === "AbortError") { tell("", false); return false; }
    if (problem.name === "SecurityError" || problem.name === "NotAllowedError") {
      return new Promise((done) => { tapFor("The backup file is ready.", "Choose the place", () => done(toAPlace(file, tell))); });
    }
    note("Problem", `Place: ${problem.name} ${problem.message}`);
    return toDownloads(file, tell, "It could not be saved there, so it is in Downloads.");
  }
}

// Whether it was handed over. "Not sent" is an answer, not a problem.
async function handOver(data, tell, words = "The file is ready.") {
  if (!navigator.share || (data.files && !navigator.canShare(data))) {
    if (!data.files) { tell("This device cannot share from here.", true); return false; }
    return toDownloads(data.files[0], tell);
  }
  try {
    await navigator.share(data);
    tell("", false);
    return true;
  } catch (problem) {
    if (problem.name === "NotAllowedError") {
      return new Promise((done) => { tapFor(words, "Go on", () => done(handOver(data, tell, words))); });
    }
    tell(problem.name === "AbortError" ? "" : "That did not work. Try once more.", problem.name !== "AbortError");
    return false;
  }
}

const pdfName = (name) => (/\.pdf$/i.test(name) ? name : `${name}.pdf`);
async function paperOf(address) {
  const began = performance.now();
  const paper = await Paper.pages(address);
  note("Last paper", `${Math.round(performance.now() - began)} ms, ${paper.made.length} page(s)`);
  return paper;
}
async function fileOf(address, name) {
  const answer = await frame.contentWindow.fetch(address);
  if (!answer.ok) throw new Error(String(answer.status));
  const content = await answer.blob();
  return new File([content], name || "report", { type: (answer.headers.get("Content-Type") || content.type).split(";")[0] });
}
function openLink(address) {
  // A payment app. When none opens, the page itself shows the other ways to pay (clinic_phone/static/pay.js).
  if (/^(upi|gpay|phonepe|paytmmp):/.test(address)) { window.location.href = address; return; }
  const chat = /^https:\/\/wa\.me\/(\d*)\?text=(.*)$/.exec(address) || /^https:\/\/wa\.me\/(\d+)$/.exec(address);
  if (!chat) { window.open(address, "_blank", "noopener"); return; }
  // Straight into WhatsApp itself; when nothing opened, its web page is offered.
  window.location.href = `whatsapp://send?${[chat[1] && `phone=${chat[1]}`, chat[2] && `text=${chat[2]}`].filter(Boolean).join("&")}`;
  window.setTimeout(() => {
    if (document.visibilityState === "visible" && document.hasFocus()) tapFor("WhatsApp did not open?", "Open its page", () => window.open(address, "_blank", "noopener"));
  }, 2500);
}

// The prescription as one picture, also when it is printed on two pages: a chat shows only the first page of a PDF, and it looked as
// if that were all (the owner, 26 Dec 2026: "the whatsapp only sends one page"). WhatsApp keeps 1600 dots of a photo's longer side;
// four of them to a millimetre are still read well, also in Marathi. A longer paper (some 26 medicines on A5) goes as a PDF.
const LONGEST = 410;
const inOnePicture = (paper) => Boolean(window.ClipboardItem && navigator.clipboard) && (paper.made.length === 1 || paper.long <= LONGEST);
const pictureOf = async (paper, trimmed) => Paper.png(paper.made.length === 1 ? paper.made[0] : await paper.uncut(), trimmed);

// iOS lets no web app put a file straight into a chosen person's chat. So two ways are offered: the prescription as a picture,
// pasted in the patient's own chat, which opens by itself; or the PDF, with the chat chosen in WhatsApp.
async function whatsapp(address, name, mobile, text, tell) {
  let paper;
  try { paper = await paperOf(address); } catch (problem) { noPaper(problem, tell); return; }
  tell("", false);
  const file = new File([Paper.pdf(paper)], pdfName(name), { type: "application/pdf" });
  const local = mobile.slice(-10);
  const steps = $("wa-steps");
  show("wa-to", `${local.slice(0, 5)} ${local.slice(5)}`);
  steps.hidden = true;
  $("wa-picture").hidden = !inOnePicture(paper);
  $("wa-picture").onclick = async () => {
    try {
      await navigator.clipboard.write([new ClipboardItem({ "image/png": pictureOf(paper) })]);
      steps.hidden = false;
      $("wa-chat").onclick = () => { $("wa").hidden = true; openLink(`https://wa.me/${mobile}?text=${encodeURIComponent(text || "")}`); };
    } catch { show("wa-hint", "The picture could not be copied. Send the PDF instead."); }
  };
  $("wa-pdf").onclick = async () => { $("wa").hidden = true; await handOver({ files: [file] }, tell, "The PDF is ready."); };
  show("wa-hint", "");
  $("wa").hidden = false;
}
$("wa-shut").onclick = () => { $("wa").hidden = true; };

// Android. Chrome gives a web page no way to hand a file to a chosen chat (only an installed app can), and a chat opened by its
// number takes words alone. But the keyboard there offers a picture that was copied just now. So one tap copies the prescription and
// opens the patient's own chat; one more, on the small picture above the keyboard, puts it in. No holding, no looking for the
// patient, and no message typed beforehand (the owner, 26 Dec 2026). Only a very long prescription goes as a PDF, through
// Android's own window. Whether the keyboard is open when the chat comes is WhatsApp's to decide: Android closes ours.
const SHOWN_HOW = 3;  // times the steps are shown before the chat opens; after that it opens at once
const COPYING = 300;  // Chrome says "copied" 0.1 to 0.2 seconds before the picture is there (measured): the app stays in front until it is
async function toTheChat(address, name, mobile, _text, tell) {
  let paper, picture = null;
  try {
    paper = await paperOf(address);
    if (!other && inOnePicture(paper)) picture = await pictureOf(paper, true);
  } catch (problem) { noPaper(problem, tell); return; }
  const count = paper.made.length;
  const all = count > 1 ? ` All ${count} pages are in it, though WhatsApp shows only the first one small.` : "";
  const asPdf = (why) => {
    tell("", false);
    tapFor(`${why} it goes as a PDF: choose WhatsApp, then the patient.${all}`, "Choose WhatsApp",
      () => handOver({ files: [new File([Paper.pdf(paper)], pdfName(name), { type: "application/pdf" })] }, tell, "The PDF is ready."));
  };
  if (other) { asPdf("In this browser the picture does not reach WhatsApp, so"); return; }
  if (!picture) { asPdf(count > 1 ? `The prescription has ${count} pages, so` : "This phone cannot copy a picture, so"); return; }
  const before = Number(localStorage.getItem("opdpro-wa-shown") || 0);
  // Chrome opens another app, and copies, only soon after a tap (5 seconds): a slow phone needs one more.
  const tooLate = () => Boolean(navigator.userActivation && !navigator.userActivation.isActive);
  const oneMoreTap = (words, next) => { tell("", false); tapFor(words, "Open the chat", next); };
  const openChat = () => { tell("", false); openLink(`https://wa.me/${mobile}`); };  // until then the button stays grey: no second tap
  const go = async () => {
    $("wa-how").hidden = true;
    const began = performance.now();
    try { await navigator.clipboard.write([new ClipboardItem({ "image/png": picture })]); } catch (problem) {
      note("Problem", `Copying: ${problem.name}`);
      asPdf("The picture could not be copied, so");
      return;
    }
    localStorage.setItem("opdpro-wa-shown", String(before + 1));
    note("Last copying", `${Math.round(picture.size / 1024)} KB in ${Math.round(performance.now() - began)} ms`);
    await wait(COPYING);
    if (tooLate()) oneMoreTap("The prescription is copied.", openChat); else openChat();
  };
  if (before >= SHOWN_HOW) {
    if (tooLate()) oneMoreTap("The prescription is ready.", go); else await go();
    return;
  }
  tell("", false);
  const local = mobile.slice(-10);
  show("wa-how-to", `${local.slice(0, 5)} ${local.slice(5)}`);
  $("wa-how-go").onclick = go;
  $("wa-how").hidden = false;
}
$("wa-how-shut").onclick = () => { $("wa-how").hidden = true; };

function noPaper(problem, tell) {
  note("Problem", `Paper: ${problem.message}`);
  program("iphone/problem", { what: `paper: ${problem.message}` }).catch(() => {});
  tell("The paper could not be made. Try once more.", true);
}

window.OPDProShell = {
  ask, openLink, android, whatsapp: android ? toTheChat : whatsapp,
  bars(top) { if (/^(#[0-9a-f]{3,8}|rgba?\([\d., ]+\))$/i.test(top || "")) document.documentElement.style.setProperty("--bars", top); },
  async share(address, name, tell) {
    let file;
    try { file = new File([Paper.pdf(await paperOf(address))], pdfName(name), { type: "application/pdf" }); } catch (problem) { noPaper(problem, tell); return; }
    await handOver({ files: [file] }, tell, "The PDF is ready.");
  },
  async print(address, _title, _size, tell) {
    try {
      const { size, made } = await paperOf(address);
      // Chrome on Android starts a second, empty page when the picture is a hair taller than the paper.
      const fits = android ? `@media print{#print-area img{width:auto;max-width:100%;max-height:${size === "a4" ? 296 : 209}mm;margin:0 auto}}` : "";
      show("page-size", `@page{size:${size === "a4" ? "210mm 297mm" : "148mm 210mm"};margin:0}${fits}`);
      const pictures = made.map((one) => Object.assign(new Image(), { src: URL.createObjectURL(new Blob([one.bytes], { type: "image/jpeg" })) }));
      $("print-area").replaceChildren(...pictures);
      await Promise.all(pictures.map((one) => one.decode()));
      tell("", false);
      window.print();
      pictures.forEach((one) => window.setTimeout(() => URL.revokeObjectURL(one.src), 120000));
    } catch (problem) { noPaper(problem, tell); }
  },
  async save(address, name, tell) {  // Android's Save PDF: into Downloads, where the iPhone has its one window for all
    if (!android) { await this.share(address, name, tell); return; }
    try { toDownloads(new File([Paper.pdf(await paperOf(address))], pdfName(name), { type: "application/pdf" }), tell); } catch (problem) { noPaper(problem, tell); }
  },
  shareText: (text, tell) => handOver({ text }, tell),
  async openFile(address, name, tell) {
    try {
      const file = await fileOf(address, name);
      if (!file.type.startsWith("image/")) {  // iOS's window shows a PDF too
        if (android) toDownloads(file, tell, "Saved in Downloads. Open it from there."); else await handOver({ files: [file] }, tell);
        return;
      }
      const picture = $("photo-picture");
      picture.src = URL.createObjectURL(file);
      $("photo").hidden = false;
      $("photo-shut").onclick = () => { $("photo").hidden = true; URL.revokeObjectURL(picture.src); picture.removeAttribute("src"); };
      tell("", false);
    } catch { tell("The file could not be opened. Try once more.", true); }
  },
  async shareFile(address, name, tell, keep = false) {
    let file;
    try { file = await fileOf(address, name); } catch { tell("The file could not be opened. Try once more.", true); return; }
    if (keep && android) toDownloads(file, tell); else await handOver({ files: [file] }, tell);
  },

  // --- backup files ---

  async handBackup(name, done, place = false) {
    let file;
    try { file = new File([await ask("takeOut", { path: `backup-file/${name}`, remove: true })], name, { type: "application/octet-stream" }); } catch {
      done("The backup file could not be read. Try once more.", true);
      return;
    }
    const kept = !android ? handOver({ files: [file] }, done, "The backup file is ready.") : place ? toAPlace(file, done) : toDownloads(file, done);
    if (await kept) {
      const page = frame.contentWindow;  // on Android the Backups page notes it and says so itself, as in the APK
      if (android && page.document.getElementById("backup-file") && page.NewOPD.backupKept) await page.NewOPD.backupKept(name);
      else await program("iphone/copy", { name }).catch(() => {});  // the name says records, photos and reports, or everything
      $("copy").hidden = true;
      if (!android) done("Backup saved.", false);
    }
  },
  pickBackup(picked) {
    const box = $("backup-box");
    box.value = "";
    box.onchange = async () => {
      const file = box.files[0];
      if (!file) return;
      try {
        await ask("putIn", { path: "restore/chosen.opdpro", file });
        picked(file.name, "");
      } catch { picked("", "The file could not be read. Try once more."); }
    };
    box.click();
  },

  // --- updates ---

  async getUpdate(progress) {
    progressOf = progress;
    try { return await ask("getUpdate"); } finally { progressOf = null; }
  },
  async useVersion(version) {
    await ask("tick").catch(() => {});  // what is being written goes first: the worker does one thing at a time
    await askBetween({ kind: "use", version });
    sessionStorage.setItem("opdpro-updated", "1");
    window.location.reload();
  },
};

// --- Android's Back, by the swipe or the key ---
// Chrome hands it over (CloseWatcher) to the window that has the focus: this one, the page's, or a paper's inside the page. All come
// here. What lies over the page closes first; until 26 Dec 2026 a swipe with the WhatsApp steps or a report's picture open left the app.
// Else the page does what its arrow does (phone.js, phoneBack). Where nothing is behind it, on the main screen, the app says so first (the
// owner: "if anyone swipes back a prompt pops up do you want to exit"), and for that moment Back is left to Chrome, which closes the app.
// It is never kept from Chrome twice in a row there: nobody is held in the app.

const handsBack = Boolean(android && window.CloseWatcher && window.navigation);
const OVER = { ready: "ready-shut", photo: "photo-shut", "wa-how": "wa-how-shut", wa: "wa-shut", details: "details-shut" };
const LEAVING = 3000;
let ears = [];
let leaving = 0;     // the clock of that moment
let went = null;     // the page that Back was asked on, until the next one is there
let sheetShut = -1000;
const addressOf = (page) => page.location.pathname + page.location.search;

function deaf() {
  for (const ear of ears) ear.destroy();
  ears = [];
}
function listen() {  // an ear hears once: so again after each Back, and for each new page
  window.clearTimeout(leaving);
  leaving = 0;
  $("again").hidden = true;
  deaf();
  if (!handsBack || !runs) return;
  try {
    const page = frame.contentWindow;
    for (const its of [window, page, ...Array.from({ length: page.frames.length }, (_none, at) => page.frames[at])]) {
      const ear = new its.CloseWatcher();
      ear.onclose = back;
      ears.push(ear);
    }
  } catch { /* the browser's own page stands in the frame: this window hears */ }
}
const stays = () => { if (leaving) listen(); };
function shut() {
  const over = Object.keys(OVER).find((id) => !$(id).hidden);
  if (over) $(OVER[over]).click();
  return Boolean(over);
}
function back() {
  listen();
  if (performance.now() - sheetShut < 150 || shut()) return;  // a sheet of the page closes by itself, and then that was all that was asked
  const page = frame.contentWindow;
  if (!page.NewOPD || !page.NewOPD.phoneBack) {  // still coming; or it never will, and then Chrome may go back by itself
    if (page.document.readyState === "complete") { deaf(); leaving = window.setTimeout(listen, LEAVING); withScripts(); }
    return;
  }
  went = { from: addressOf(page), when: Date.now() };
  let said = "";
  try { said = page.NewOPD.phoneBack(); } catch (problem) {  // whatever is wrong on a page, Back never stands still
    note("Problem", `Back on ${page.location.pathname}: ${problem.message}`);
    if (page.navigation.currentEntry.index > 0) page.history.back(); else said = "exit";
  }
  if (said === "exit") leave(page);
}
function leave(page, tries = 0) {
  const steps = page.navigation;
  const at = steps.currentEntry.index;
  if (!at || tries > 2) { sayGoodbye(); return; }
  // Back closes the app only from the beginning of its history: so there first, and the page that opens there says it (arrived).
  went = { from: addressOf(page), when: Date.now(), out: tries + 1 };
  const { committed, finished } = steps.traverseTo(steps.entries()[0].key);
  finished.catch(() => {});
  committed.catch((problem) => { if (problem.name === "InvalidStateError") page.history.go(-at); });  // from before Android closed the app: see takeBack
  leaving = window.setTimeout(sayGoodbye, 4000);  // should no page come of it; a slow phone may need a second or two
}
function sayGoodbye() {
  window.clearTimeout(leaving);
  went = null;
  deaf();
  $("again").hidden = false;
  leaving = window.setTimeout(listen, LEAVING);
  if (Place.about().size < 1048576) keepByItself();  // now, because once Chrome closes the app there is no time: a small file takes 0.3 s
}
Object.assign(window.OPDProShell, {
  handsBack, listen, shut, begins,
  sheetShut: () => { sheetShut = performance.now(); },
  arrived() {  // a page is there. One that Back came to again has nothing behind it either: the licence, once the free days are over
    const page = frame.contentWindow;
    const was = went;
    went = null;
    if (was && finger <= was.when && (was.out || was.from === addressOf(page))) leave(page, was.out);
  },
});
document.addEventListener("click", stays, true);

// --- one tap a day: a copy outside the app ---

let notNow = 0;
async function askForCopy() {
  try {
    if (Date.now() < notNow || !/\/p\/?$/.test(frame.contentWindow.location.pathname)) { $("copy").hidden = true; return; }
    const state = await program("iphone/copy");
    if (toPlace) {
      const { chosen, name, problem } = Place.about();
      if (state.due && Place.byItself && !problem && await Place.allowed()) state.due = false;  // it goes by itself, once she puts the phone aside
      show("copy-how", problem || (chosen ? `Tap once, and allow it when Chrome asks. Your file “${name}” is then kept up to date while the app is open.` : NO_PLACE));
      show("copy-go", chosen ? "Back up now" : "Choose Google Drive");
      show("copy-other", chosen ? "Another place" : "Save in Downloads");
      $("copy-other").onclick = chosen ? () => byTap(window.OPDProShell.place.another) : inDownloads;
      $("copy-other").hidden = chosen && !problem;
    }
    $("copy").hidden = !state.due;
    show("copy-last", state.last ? `The last backup was on ${state.last.slice(8, 10)}-${state.last.slice(5, 7)} at ${state.last.slice(11)}.` : "There is no backup yet.");
  } catch { /* the next time the main screen shows */ }
}
if (android) show("copy-how", "If this phone is lost, or Chrome's data is cleared, only a backup brings your records back. It goes to Downloads; copy it to Google Drive too, from Backups.");
$("copy-later").onclick = () => { notNow = Date.now() + 3 * 3600 * 1000; $("copy").hidden = true; };
const copyTold = (message, problem) => { if (message) show("copy-last", message); if (!problem && message) $("copy").hidden = true; };
$("copy-go").onclick = async () => {
  $("copy-go").disabled = true;
  await (toPlace ? byTap(saveInPlace) : inDownloads());
  $("copy-go").disabled = false;
};
async function byTap(save) {
  if (!await save((message, isProblem) => { if (message && !isProblem) show("copy-last", message); })) { await askForCopy(); return; }  // which says what was wrong
  $("copy").hidden = true;
  frame.contentWindow.OPDPro.toast("Backup saved.");
}
async function inDownloads() {
  try {
    const { name } = await program("phone/backups/file", {});
    await window.OPDProShell.handBackup(name, copyTold);
  } catch { show("copy-last", "The backup could not be made. Try once more."); }
}

// --- the backup in the file chosen once (place.js) ---
// By a tap: on the card above, or on the Backups page. By itself: when the app is put aside, so that nobody waits for it, and while it is
// open in a moment when nobody touches it, after ten minutes, or two hours for a big file (as the PC's own backups); only when something was written since, and never when far fewer patients are here
// than in the file (an older backup was brought back, or something was lost): then it waits for a tap, and asks.

const toPlace = android && Place.can;
const KEEP_HOURS = 2;
const NO_PLACE = "If this phone is lost, only a backup brings your records back. Choose a place in Google Drive once: tap ☰, Drive, My Drive, Save. "
  + "Do not tap an older backup there: it would be emptied.";
const farFewer = (patients) => Place.patients > 20 && patients < Place.patients * 0.9;
let keeping = false;
async function intoPlace(patients, byItself = false) {
  const began = Date.now();
  const content = await ask("backupInSteps", { byItself });
  if (!content) return;  // somebody was at work all the time
  await Place.write(content, patients);
  await program("iphone/copy", { name: Place.about().name, at: began / 1000 });  // what is written from here on is not in it
  note("Backup in its place", `${Math.max(1, Math.round(content.size / 1024))} KB in ${Date.now() - began} ms, ${new Date().toLocaleTimeString("en-GB")}`);
}
async function saveInPlace(tell) {  // true when it was saved; tell(words, whether that is a problem)
  if (keeping) return false;
  keeping = true;
  try {
    await Place.ready;
    if (!Place.chosen && !await Place.choose()) { tell("", false); return false; }
    if (!await Place.allowed(true)) throw new DOMException("", "NotAllowedError");
    const { patients } = await program("iphone/copy");
    if (farFewer(patients) && !await frame.contentWindow.NewOPD.ask(`There are ${patients} patients here now, and ${Place.patients} in the backup file. Write over the file all the same?`,
      { ok: "Write over it", cancel: "Keep the file" })) { tell("", false); return false; }
    tell("Saving the backup…", false);
    await intoPlace(patients);
    tell("", false);
    return true;
  } catch (problem) {
    note("Problem", `Place: ${problem.name} ${problem.message}`);
    tell(await Place.failed(problem), true);
    return false;
  } finally { keeping = false; }
}
// A big file (some thousand patients) is begun only when the phone has lain there for a while: the first piece of the work, a copy of the
// records, takes a second in a clinic of 30,000, and just that second a doctor would wait who only looked at WhatsApp.
async function keepWhenAway() {
  if (Place.about().size > 2 * 1048576) await wait(20000);
  // Too soon after the last one: a little later, then, while the phone still lies there. Android lets the app work for some minutes. Else the
  // last work of the day would be missing in the file.
  const early = Place.notBefore() - Date.now();
  if (early > 0 && early < 4 * 60000) await wait(early + 200);
  if (document.visibilityState !== "visible") await keepByItself();
}
async function keepByItself() {
  if (!toPlace || keeping || !runs || !Place.byItself || Date.now() < Place.notBefore()) return;
  keeping = true;
  try {
    if (!await Place.allowed()) return;
    const { changed, patients, restored } = await program("iphone/copy");
    if (!changed) return;
    if (restored || farFewer(patients)) { await Place.keep({ held: restored ? "restored" : "fewer" }); return; }
    await intoPlace(patients, true);
  } catch (problem) {
    note("Problem", `Place, by itself: ${problem.name} ${problem.message}`);
    await Place.failed(problem).catch(() => {});
  } finally { keeping = false; }
}
if (toPlace) window.OPDProShell.place = {
  async state() {
    await Place.ready;
    const { changed } = Place.chosen ? await program("iphone/copy") : {};
    return { ...Place.about(), allowed: await Place.allowed(), changed: Boolean(changed) };
  },
  save: saveInPlace,
  async another(tell) { try { return await Place.choose() && await saveInPlace(tell); } catch (problem) { tell(await Place.failed(problem), true); return false; } },
  stop: () => Place.stop(),
};

// --- starting ---

function count(name) {  // only that one more device asked for this small file: nothing about the clinic is sent
  if (COUNTS) fetch(COUNTS + (android ? "android-" : "") + name, { mode: "no-cors", cache: "no-store" }).catch(() => {});  // Android's phones apart (3.0.0)
}
async function lookForUpdate() {
  const last = Number(localStorage.getItem("opdpro-looked") || 0);
  if (!navigator.onLine || Date.now() - last < 20 * 3600 * 1000) return;
  const state = await ask("look").catch(() => null);
  if (state && !state.problem) { localStorage.setItem("opdpro-looked", String(Date.now())); count("looks.txt"); }
}
// The app's own chores (its backup inside, the look for a new version) wait until the doctor has touched nothing for a while. They
// came due while the phone was locked and began the moment it was opened, and the first tap waited behind them (26 Dec 2026).
const QUIET = 20000;
let touched = 0, finger = 0;
const touch = (event) => { touched = Date.now(); if (event) finger = touched; };
// And when the phone is opened again the program is asked for something at once, before the first tap: a phone puts the memory of a
// sleeping app aside, and brings it back only when it is needed. Measured with the memory pushed out: the first page 0.28 s, with this
// 0.19 s, as on any other tap. The list of patients alone is only read, and nothing of it is shown.
let away = 0;
document.addEventListener("visibilitychange", () => {
  touch();
  if (document.visibilityState !== "visible") { away = Date.now(); keepWhenAway(); }
  else if (runs && Date.now() - away > 20000) frame.contentWindow.fetch(new URL("p/phone/patients?partial=1", location.href)).catch(() => {});
});
frame.addEventListener("load", () => {
  touch();
  for (const name of frame.contentDocument ? ["pointerdown", "keydown"] : []) frame.contentDocument.addEventListener(name, touch, { capture: true, passive: true });
  if (frame.contentDocument) frame.contentDocument.addEventListener("click", stays, true);
  withScripts();
});
// A page that was cut off while it loaded has none of its scripts: it looks as always, but its buttons and Back are dead (seen on a very
// busy PC, 26 Dec 2026, where Esc had stopped it). Such a page does not say that it is there. So two seconds after a page has begun the
// app looks for itself. It is asked for again, twice at most; never sent again, should it have been a form.
let mended = [];
let looking = 0;
function begins() {
  window.clearTimeout(looking);
  looking = window.setTimeout(withScripts, 2000);
}
function withScripts() {
  let page, at;
  try { page = frame.contentWindow; at = page.location.pathname; if (page.NewOPD || !at.startsWith(new URL("p/", location.href).pathname)) return; } catch { return; }
  if (page.document.readyState !== "complete") { begins(); return; }  // still coming: a slow phone
  mended = mended.filter((when) => Date.now() - when < 20000);
  if (mended.length > 1) return;
  mended.push(Date.now());
  note("Problem", `${at} came without its scripts`);
  page.location.replace(at + page.location.search);
}
async function quiet() {  // for a quarter of an hour at most, counted in turns and not by the clock: a locked phone stops the turns
  for (let turn = 0; turn < 450 && (document.visibilityState !== "visible" || Date.now() - touched < QUIET); turn += 1) await wait(2000);
}
async function running(version) {
  runs = true;
  await askBetween({ kind: "started" }).catch(() => {});
  frame.addEventListener("load", askForCopy);
  // In the place of a page that Chrome opened again there from before, and not after it. On a slow phone that one may still be coming
  // now, or its error; the start screen stays until our own first page is there.
  const asked = performance.timeOrigin + performance.now();
  frame.contentWindow.location.replace(new URL("p/", location.href));
  await Promise.race([wait(20000), new Promise((done) => {
    frame.addEventListener("load", function there() {
      try { if (frame.contentWindow.performance.timeOrigin < asked) return; } catch { return; }
      frame.removeEventListener("load", there);
      done();
    });
  })]);
  $("starting").hidden = true;
  if (standalone || config.test) {
    if (!localStorage.getItem("opdpro-counted")) { localStorage.setItem("opdpro-counted", version); count("installs.txt"); }
    else if (localStorage.getItem("opdpro-counted") !== version) { localStorage.setItem("opdpro-counted", version); count("updates.txt"); }
  }
  for (;;) {
    await quiet();
    await ask("tick").catch(() => {});
    const { at, size } = Place.about();
    if (Date.now() - at > (size < 1048576 ? TICK_MINUTES * 2 : KEEP_HOURS * 60) * 60000) await keepByItself();
    await lookForUpdate();
    if (navigator.onLine) await ask("lookAtKeys").catch(() => {});
    await wait(TICK_MINUTES * 60000);
  }
}

// The service worker, with the whole app on the device. The first time it fetches about 25 MB and says how far it is.
async function download() {
  const between = navigator.serviceWorker;
  between.addEventListener("message", ({ data, ports }) => {
    if (data.kind === "runs") ports[0].postMessage(runs);
    if (data.kind === "ask") worker.postMessage({ request: data.request }, data.request.body ? [ports[0], data.request.body] : [ports[0]]);
    if (data.kind === "loading") {
      $("start-meter").hidden = false;
      $("start-meter").firstElementChild.style.width = `${Math.round((data.done / data.total) * 100)}%`;
      show("start-text", `Downloading OPDNova: ${Math.round(data.done / 1048576)} of ${Math.round(data.total / 1048576)} MB. Only this once.`);
    }
  });
  between.startMessages();
  if (between.controller) { between.register("sw.js", { updateViaCache: "none" }).catch(() => {}); return; }  // no need of the internet
  show("start-text", "Downloading OPDNova. Keep the app open.");
  // The owner, 26 Dec 2026: "the icon never came on home screen". A Samsung puts a new app among all apps only, and no web app can put
  // itself on the Home Screen. This first download is the moment to say how, with nothing to press.
  $("start-icon").hidden = !(android && standalone);
  const controlled = new Promise((done) => { between.addEventListener("controllerchange", done, { once: true }); });
  const registration = await between.register("sw.js", { updateViaCache: "none" });
  const coming = registration.installing || registration.waiting;
  const lost = new Promise((_done, fail) => {
    if (coming) coming.addEventListener("statechange", () => { if (coming.state === "redundant") fail(new Error("DOWNLOAD")); });
  });
  await Promise.race([between.controller ? null : controlled, lost]);
  $("start-meter").hidden = true;
}
async function begin() {
  $("install").hidden = true;
  $("starting").hidden = false;
  $("start-again").hidden = true;
  $("start-send").hidden = true;
  try { await download(); } catch (problem) {
    note("Problem", problem.message);
    show("start-text", "The download did not finish. Check the internet connection, then try again: it goes on from where it stopped.");
    $("start-again").hidden = false;
    return;
  }
  config = await (await fetch("config.json")).json();
  note("Version", config.version);
  note("Kept safe by the device", navigator.storage.persist ? String(await navigator.storage.persist()) : "not known");
  worker = new Worker("worker.js", { type: "module" });
  worker.onmessage = heard;
  worker.onerror = (event) => stopped(event.message || "The worker stopped.");
}
$("start-again").onclick = () => window.location.reload();
$("start-send").onclick = () => handOver({ text: [android ? "OPDNova for Android (web app)" : "OPDNova for iPhone", navigator.userAgent, ...Object.entries(facts).map(([name, value]) => `${name}: ${value}`)].join("\n") }, () => {});
window.OPDProFacts = facts;

// --- a test copy's own page of measures: what the owner reads out or sends (bridge.js opens it from the line at the top) ---
window.OPDProShell.details = async () => {
  const room = await navigator.storage.estimate().catch(() => ({}));
  note("Kept safe by the device", String(await navigator.storage.persisted().catch(() => "not known")));
  note("Opened as", standalone ? "an installed app" : "a page in the browser");
  note("Room", `${Math.round((room.usage || 0) / 1048576)} MB used of ${Math.round((room.quota || 0) / 1048576)} MB`);
  note("Phone", `${navigator.hardwareConcurrency || "?"} cores, ${navigator.deviceMemory || "?"} GB or more, screen ${window.innerWidth} x ${window.innerHeight}`);
  note("Graphics", graphics());
  const exact = await (navigator.userAgentData && navigator.userAgentData.getHighEntropyValues ? navigator.userAgentData.getHighEntropyValues(["model", "platformVersion", "fullVersionList"]).catch(() => null) : null);
  if (exact) note("Model", `${exact.model || "?"}, system ${exact.platformVersion || "?"}, ${(exact.fullVersionList || []).map((one) => `${one.brand} ${one.version}`).filter((one) => !/Not.?A.?Brand/i.test(one)).join(", ")}`);
  note("Place to save", String(Boolean(window.showSaveFilePicker)));
  note("Pages", pagesTook());
  show("details-copy", "Copy these details");
  show("details-text", [navigator.userAgent, ...Object.entries(facts).map(([name, value]) => `${name}: ${value}`)].join("\n"));
  $("details").hidden = false;
};
function graphics() {
  try {
    const gl = document.createElement("canvas").getContext("webgl"), more = gl.getExtension("WEBGL_debug_renderer_info");
    return String(gl.getParameter(more ? more.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
  } catch { return "not known"; }
}
$("details-shut").onclick = () => { $("details").hidden = true; };
$("details-copy").onclick = async () => {
  try { await navigator.clipboard.writeText($("details-text").textContent); show("details-copy", "Copied. Now paste it in your message."); }
  catch { handOver({ text: $("details-text").textContent }, () => {}); }
};

// How long the pages take as the doctor sees them, from the tap to the page being there: for the test details only. The numbers
// in an address are left out, and no address holds a name.
const took = [];
frame.addEventListener("load", () => {
  const page = frame.contentWindow;
  const one = page.performance.getEntriesByType("navigation")[0];
  if (!one || !page.location.pathname.startsWith("/")) return;
  took.push([Math.round(one.loadEventStart), page.location.pathname.replace(/^.*?\/p(?=\/|$)/, "").replace(/\d+/g, "#") || "/"]);
  if (took.length > 300) took.shift();
});
function pagesTook() {
  if (!took.length) return "none yet";
  const sorted = [...took].sort((x, y) => x[0] - y[0]);
  return `${took.length} shown, usually ${sorted[Math.floor(sorted.length / 2)][0]} ms; slowest ${sorted.slice(-3).reverse().map(([ms, at]) => `${at} ${ms} ms`).join(", ")}`;
}

const missing = !("serviceWorker" in navigator) || typeof WebAssembly !== "object" || !(navigator.storage && navigator.storage.getDirectory)
  || !("FileSystemFileHandle" in window) || !CSS.supports("selector(:has(*))");
const here = window.location.hash === "#here";  // for trying it in an ordinary browser window: records there are not safe
// The app starts on Apple's devices, in Apple's own browser, and on Android phones, in Chrome (3.0.0). Others can put a page on their
// desktop as well, but what it keeps there can be copied from one PC to the next, the licence with it (2.1.8). Not held to this: this PC's
// own tests, a test copy (which ends by itself), and a device where the app has run before: its records must stay within reach.
const apple = /iPhone|iPad|Macintosh/.test(navigator.userAgent);
const ranHere = Boolean(localStorage.getItem("opdpro-counted"));
const may = (apple && /^Apple/.test(navigator.vendor)) || local || (phone && ANDROID_OPEN) || ranHere;
// The first page on an Android phone: Chrome offers its own install window through this button; the steps are for when it does not.
let offer = null, installed = false;  // installed: just now, from this page; the guide to the icon then stays
const INSTALL_WORDS = $("install-text").textContent;
// Not on a PC, and not in Samsung Internet and others: they offer it too. Without the manifest their own menus have nothing to install.
const installsHere = android && !inside && !other;
const noInstall = () => { const manifest = document.querySelector('link[rel="manifest"]'); if (manifest) manifest.remove(); };
window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();
  if (!installsHere || missing || installed) return;
  offer = event;
  $("installed").hidden = true;  // offered again: it was taken off the phone since
  for (const id of ["install-note", "install-ways"]) $(id).hidden = false;
  show("install-text", INSTALL_WORDS);
  $("install-go").hidden = false;
  $("install-android").hidden = true;
});
window.addEventListener("appinstalled", () => {
  if (!installsHere) return;
  offer = null;
  installed = true;
  try { localStorage.setItem("opdpro-installed", "1"); } catch { /* the guide is shown now all the same */ }
  findIcon("OPDNova is installed. Now open it from its icon:");
});
// After the install (the owner, 26 Dec 2026: "guide them to look for the shortcut"): where the icon is, and nothing else to press.
function findIcon(words) {
  for (const id of ["install-go", "install-chrome", "install-android", "install-note", "install-ways"]) $(id).hidden = true;
  show("install-text", words);
  $("installed").hidden = false;
}
$("install-go").onclick = async () => {
  if (!offer) return;
  offer.prompt();
  const { outcome } = await offer.userChoice;
  offer = null;  // Chrome lets each offer be used once
  $("install-go").hidden = true;
  if (outcome !== "accepted") $("install-android").hidden = false;
};
function onAndroid() {
  $("install").hidden = false;
  $("install-steps").hidden = true;
  show("install-title", "OPDNova for Android");
  if (!installsHere) {
    noInstall();
    show("install-text", "Open this page in Chrome and install the app from there. In other browsers some things do not work, such as sending a prescription on WhatsApp.");
    $("install-chrome").href = `intent://${window.location.host}${window.location.pathname}#Intent;scheme=https;package=com.android.chrome;end`;
    $("install-chrome").hidden = false;
    return;
  }
  if (missing) { show("install-text", "This phone's Chrome is too old for OPDNova. Update Chrome in the Play Store, then open this page again."); return; }
  let before = false;
  try { before = localStorage.getItem("opdpro-installed") === "1"; } catch { /* not known */ }
  if (before) { findIcon("OPDNova is already installed on this phone. Open it from its icon:"); return; }
  for (const id of ["install-android", "install-note", "install-ways"]) $(id).hidden = false;
}

if (android && may && !missing && (standalone || here) && (ranHere || installsHere)) begin();
else if (android) onAndroid();
else if (missing) {
  $("install").hidden = false;
  $("install-steps").hidden = true;
  show("install-text", "This iPhone or iPad needs a newer iOS for OPDNova: Settings, General, Software Update. On a recent one, open this page in Safari.");
} else if (may && (standalone || here)) begin();
else {
  $("install").hidden = false;
  if (!apple) {  // a PC: most come here from the website's button
    noInstall();
    show("install-title", "OPDNova for phones and tablets");
    show("install-text", "Open this page on the phone or tablet itself: in Chrome on Android, in Safari on an iPhone or iPad. OPDNova for Windows is on our website.");
    $("install-steps").hidden = true;
    $("install-other").hidden = false;
  }
  else if (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints < 2) { $("install-steps").hidden = true; $("install-mac").hidden = false; }
}
