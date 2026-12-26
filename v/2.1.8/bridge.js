"use strict";
// Stands in for Android's AppBridge (window.OPDProApp) in every page of the program: the app's own window (shell.js) does the
// work. First in every page (clinic_iphone/start.py), so it is there when the page's scripts look for it.
(() => {
  const shell = window.top !== window && window.top.OPDProShell;
  if (!shell) return;
  const said = (name) => (...values) => { if (window.NewOPD && window.NewOPD[name]) window.NewOPD[name](...values); };
  const tell = said("appStatus");
  window.OPDProApp = {
    knowsSent: true,  // iOS says whether a file was handed over
    bars: (top) => shell.bars(top),
    print: () => window.print(),
    printPage: (address, title, paper) => shell.print(address, title, paper, tell),
    sharePdf: (address, name, mobile, text) => (mobile ? shell.whatsapp(address, name, mobile, text, tell) : shell.share(address, name, tell)),
    savePdf: (address, name) => shell.share(address, name, tell),
    shareText: (text) => shell.shareText(text, tell),
    openFile: (address, name) => shell.openFile(address, name, tell),
    shareFile: (address, name) => shell.shareFile(address, name, tell),
    saveFile: (address, name) => shell.shareFile(address, name, tell),
    openLink: (address) => shell.openLink(address),
    saveBackup: (name) => shell.handBackup(name, said("backupDone")),
    sendBackup: (name) => shell.handBackup(name, said("backupDone")),
    pickBackup: () => shell.pickBackup(said("backupPicked")),
    lookForUpdate: () => shell.ask("look"),
    getUpdate: (progress) => shell.getUpdate(progress),
    installUpdate: (version) => shell.useVersion(version),
  };
  // A link out of the program (WhatsApp, a payment app) must not open inside the app's frame.
  document.addEventListener("click", (event) => {
    const link = event.target.closest && event.target.closest("a[href]");
    if (!link || link.origin === window.location.origin || !/^(https?|tel|mailto|whatsapp|upi|gpay|phonepe|paytmmp):$/.test(link.protocol)) return;
    event.preventDefault();
    event.stopPropagation();
    shell.openLink(link.href);
  }, true);

  // --- sliding back from the edge, and Home (the owner, 19 Dec 2026) ---
  // iOS's slide goes through every page that was opened, in order. It must do what the arrow does instead (phone.js,
  // phoneBack: closes a sheet, goes a step back in a visit, or to the screen before). So each page, once touched, gets a second
  // place in the history: sliding back comes to the first one, still on this page, and the arrow's work is done from there.
  if (window.parent !== window.top) return;  // a paper shown inside a page has no going back
  const here = () => window.location.pathname + window.location.search;
  const arrived = window.performance.getEntriesByType("navigation")[0];
  // A page slid away from before it was touched: iOS has opened an older one, so go where that page's arrow led.
  const due = arrived && arrived.type === "back_forward" && shell.left && shell.left.at !== here() ? shell.left.up : null;
  if (due && due !== here()) { window.location.replace(due); return; }

  const arm = () => {
    if (window.history.state && window.history.state.opdproFirst === false) return;
    window.history.replaceState({ ...window.history.state, opdproFirst: true }, "");
    window.history.pushState({ ...window.history.state, opdproFirst: false }, "");
  };
  ["touchend", "click", "keydown"].forEach((name) => document.addEventListener(name, arm, { capture: true, passive: true }));
  window.addEventListener("popstate", (event) => {
    if (!event.state || event.state.opdproFirst !== true || !window.NewOPD || !window.NewOPD.phoneBack) return;
    arm();
    window.NewOPD.phoneBack();
  });
  document.addEventListener("DOMContentLoaded", () => {
    const phone = window.OPDPro;
    if (!phone) return;
    const home = new URL("./p/", window.top.location.href).pathname;
    const inProgram = (address) => (address.startsWith(home) || address.startsWith("http") ? address : home + address.replace(/^\//, ""));
    const told = () => { shell.left = { at: here(), up: document.body.dataset.place === "home" ? here() : inProgram(phone.upAddress()) }; };
    told();
    window.addEventListener("pagehide", told);
    const arrow = document.querySelector(".bar [data-back-button]");
    if (arrow && !document.querySelector(".nav")) {  // the screens without the places along the bottom
      const button = Object.assign(document.createElement("a"), { className: "icon-btn", href: home, innerHTML: phone.ic("home", 22) });
      button.setAttribute("aria-label", "Home");
      arrow.after(button);
    }
  });
})();
