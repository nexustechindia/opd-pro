"use strict";
// The app's own window on an iPhone or iPad (docs/IPHONE.md): it starts the program (worker.js), shows its pages in a frame,
// and does what a page asks of the device (bridge.js): PDFs, WhatsApp, printing, backup files, updates.
const $ = (id) => document.getElementById(id);
const frame = $("app");
const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
const COUNTS = "https://github.com/nexustechindia/opd-pro/releases/download/iphone/";  // the app's place on GitHub, whose own download counts tell how many installed it; "" in a test copy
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
  STORE_IN_USE: "OPD Pro is open in another window. Close that one, then open this again.",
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
  note("Problem", text);
  console.error(text);
  const known = Object.keys(WORDS).find((name) => text.includes(name));
  $("starting").hidden = false;
  $("start-meter").hidden = true;
  show("start-text", known ? WORDS[known] : "OPD Pro could not start. Close it and open it again. Your records are not touched.");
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

// Whether it was handed over. "Not sent" is an answer, not a problem.
async function handOver(data, tell, words = "The file is ready.") {
  if (!navigator.share || (data.files && !navigator.canShare(data))) {
    if (!data.files) { tell("This device cannot share from here.", true); return false; }
    const link = Object.assign(document.createElement("a"), { href: URL.createObjectURL(data.files[0]), download: data.files[0].name });
    link.click();
    tell("Saved in Downloads.", false);
    return true;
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
  window.location.href = `whatsapp://send?${chat[1] ? `phone=${chat[1]}&` : ""}text=${chat[2] || ""}`;
  window.setTimeout(() => {
    if (document.visibilityState === "visible" && document.hasFocus()) tapFor("WhatsApp did not open?", "Open its page", () => window.open(address, "_blank", "noopener"));
  }, 2500);
}

// iOS lets no web app put a file straight into a chosen person's chat. So two ways are offered: the prescription as a picture,
// pasted in the patient's own chat, which opens by itself; or the PDF, with the chat chosen in WhatsApp.
async function whatsapp(address, name, mobile, text, tell) {
  let paper;
  try { paper = await paperOf(address); } catch (problem) { noPaper(problem, tell); return; }
  tell("", false);
  const file = new File([Paper.pdf(paper)], pdfName(name), { type: "application/pdf" });
  const local = mobile.slice(-10);
  const steps = $("wa-steps");
  const several = paper.made.length > 1;
  show("wa-to", `${local.slice(0, 5)} ${local.slice(5)}`);
  steps.hidden = true;
  $("wa-picture").hidden = several || !window.ClipboardItem || !navigator.clipboard;
  $("wa-picture").onclick = async () => {
    try {
      await navigator.clipboard.write([new ClipboardItem({ "image/png": Paper.png(paper.made[0]) })]);
      steps.hidden = false;
      $("wa-chat").onclick = () => { $("wa").hidden = true; openLink(`https://wa.me/${mobile}?text=${encodeURIComponent(text || "")}`); };
    } catch { show("wa-hint", "The picture could not be copied. Send the PDF instead."); }
  };
  $("wa-pdf").onclick = async () => { $("wa").hidden = true; await handOver({ files: [file] }, tell, "The PDF is ready."); };
  show("wa-hint", "");
  $("wa").hidden = false;
}
$("wa-shut").onclick = () => { $("wa").hidden = true; };

function noPaper(problem, tell) {
  note("Problem", `Paper: ${problem.message}`);
  program("iphone/problem", { what: `paper: ${problem.message}` }).catch(() => {});
  tell("The paper could not be made. Try once more.", true);
}

window.OPDProShell = {
  ask, openLink, whatsapp,
  bars(top) { if (/^(#[0-9a-f]{3,8}|rgba?\([\d., ]+\))$/i.test(top || "")) document.documentElement.style.setProperty("--bars", top); },
  async share(address, name, tell) {
    let file;
    try { file = new File([Paper.pdf(await paperOf(address))], pdfName(name), { type: "application/pdf" }); } catch (problem) { noPaper(problem, tell); return; }
    await handOver({ files: [file] }, tell, "The PDF is ready.");
  },
  async print(address, _title, _size, tell) {
    try {
      const { size, made } = await paperOf(address);
      show("page-size", `@page{size:${size === "a4" ? "210mm 297mm" : "148mm 210mm"};margin:0}`);
      const pictures = made.map((one) => Object.assign(new Image(), { src: URL.createObjectURL(new Blob([one.bytes], { type: "image/jpeg" })) }));
      $("print-area").replaceChildren(...pictures);
      await Promise.all(pictures.map((one) => one.decode()));
      tell("", false);
      window.print();
      pictures.forEach((one) => window.setTimeout(() => URL.revokeObjectURL(one.src), 120000));
    } catch (problem) { noPaper(problem, tell); }
  },
  shareText: (text, tell) => handOver({ text }, tell),
  async openFile(address, name, tell) {
    try {
      const file = await fileOf(address, name);
      if (!file.type.startsWith("image/")) { await handOver({ files: [file] }, tell); return; }  // iOS's window shows a PDF too
      const picture = $("photo-picture");
      picture.src = URL.createObjectURL(file);
      $("photo").hidden = false;
      $("photo-shut").onclick = () => { $("photo").hidden = true; URL.revokeObjectURL(picture.src); picture.removeAttribute("src"); };
      tell("", false);
    } catch { tell("The file could not be opened. Try once more.", true); }
  },
  async shareFile(address, name, tell) {
    let file;
    try { file = await fileOf(address, name); } catch { tell("The file could not be opened. Try once more.", true); return; }
    await handOver({ files: [file] }, tell);
  },

  // --- backup files ---

  async handBackup(name, done) {
    let file;
    try { file = new File([await ask("takeOut", { path: `backup-file/${name}`, remove: true })], name, { type: "application/octet-stream" }); } catch {
      done("The backup file could not be read. Try once more.", true);
      return;
    }
    if (await handOver({ files: [file] }, done, "The backup file is ready.")) {
      await program("iphone/copy", { name }).catch(() => {});  // the name says records, photos and reports, or everything
      $("copy").hidden = true;
      done("Backup saved.", false);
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

// --- one tap a day: a copy outside the app ---

let notNow = 0;
async function askForCopy() {
  try {
    if (Date.now() < notNow || !/\/p\/?$/.test(frame.contentWindow.location.pathname)) { $("copy").hidden = true; return; }
    const state = await program("iphone/copy");
    $("copy").hidden = !state.due;
    show("copy-last", state.last ? `The last backup was on ${state.last.slice(8, 10)}-${state.last.slice(5, 7)} at ${state.last.slice(11)}.` : "There is no backup yet.");
  } catch { /* the next time the main screen shows */ }
}
$("copy-later").onclick = () => { notNow = Date.now() + 3 * 3600 * 1000; $("copy").hidden = true; };
$("copy-go").onclick = async () => {
  $("copy-go").disabled = true;
  try {
    const { name } = await program("phone/backups/file", {});
    await window.OPDProShell.handBackup(name, (message, problem) => { if (message) show("copy-last", message); if (!problem && message) $("copy").hidden = true; });
  } catch { show("copy-last", "The backup could not be made. Try once more."); }
  $("copy-go").disabled = false;
};

// --- starting ---

function count(name) {  // only that one more device asked for this small file: nothing about the clinic is sent
  if (COUNTS) fetch(COUNTS + name, { mode: "no-cors", cache: "no-store" }).catch(() => {});
}
async function lookForUpdate() {
  const last = Number(localStorage.getItem("opdpro-looked") || 0);
  if (!navigator.onLine || Date.now() - last < 20 * 3600 * 1000) return;
  const state = await ask("look").catch(() => null);
  if (state && !state.problem) { localStorage.setItem("opdpro-looked", String(Date.now())); count("looks.txt"); }
}
async function running(version) {
  runs = true;
  await askBetween({ kind: "started" }).catch(() => {});
  frame.addEventListener("load", askForCopy);
  frame.src = "p/";
  await new Promise((done) => { frame.addEventListener("load", done, { once: true }); });
  $("starting").hidden = true;
  if (standalone || config.test) {
    if (!localStorage.getItem("opdpro-counted")) { localStorage.setItem("opdpro-counted", version); count("installs.txt"); }
    else if (localStorage.getItem("opdpro-counted") !== version) { localStorage.setItem("opdpro-counted", version); count("updates.txt"); }
  }
  await wait(20000);
  for (;;) {
    await ask("tick").catch(() => {});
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
      show("start-text", `Downloading OPD Pro: ${Math.round(data.done / 1048576)} of ${Math.round(data.total / 1048576)} MB. Only this once.`);
    }
  });
  between.startMessages();
  if (between.controller) { between.register("sw.js", { updateViaCache: "none" }).catch(() => {}); return; }  // no need of the internet
  show("start-text", "Downloading OPD Pro. Keep the app open.");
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
$("start-send").onclick = () => handOver({ text: ["OPD Pro for iPhone", navigator.userAgent, ...Object.entries(facts).map(([name, value]) => `${name}: ${value}`)].join("\n") }, () => {});
window.OPDProFacts = facts;

const missing = !("serviceWorker" in navigator) || typeof WebAssembly !== "object" || !(navigator.storage && navigator.storage.getDirectory)
  || !("FileSystemFileHandle" in window) || !CSS.supports("selector(:has(*))");
const here = window.location.hash === "#here";  // for trying it in an ordinary browser window: records there are not safe
// The app starts on Apple's devices, in Apple's own browser. Others can put a page on their desktop as well, but what it keeps there
// can be copied from one PC to the next, the licence with it (2.1.8). Not held to this: this PC's own tests, a test copy (which ends by
// itself), and a device where the app has run before: its records must stay within reach.
const apple = /iPhone|iPad|Macintosh/.test(navigator.userAgent);
const may = (apple && /^Apple/.test(navigator.vendor)) || /^(localhost|127\.0\.0\.1)$/.test(window.location.hostname) || !COUNTS
  || Boolean(localStorage.getItem("opdpro-counted"));
if (missing) {
  $("install").hidden = false;
  $("install-steps").hidden = true;
  show("install-text", "This iPhone or iPad needs a newer iOS for OPD Pro: Settings, General, Software Update. On a recent one, open this page in Safari.");
} else if (may && (standalone || here)) begin();
else {
  $("install").hidden = false;
  if (!apple) { show("install-text", "This page is for an iPhone or iPad. OPD Pro for Android and Windows is on our website."); $("install-steps").hidden = true; $("install-other").hidden = false; }
  else if (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints < 2) { $("install-steps").hidden = true; $("install-mac").hidden = false; }
}
