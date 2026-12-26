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
    savePdf: (address, name) => shell.save(address, name, tell),
    shareText: (text) => shell.shareText(text, tell),
    openFile: (address, name) => shell.openFile(address, name, tell),
    shareFile: (address, name) => shell.shareFile(address, name, tell),
    saveFile: (address, name) => shell.shareFile(address, name, tell, true),
    openLink: (address) => shell.openLink(address),
    saveBackup: (name) => shell.handBackup(name, said("backupDone")),
    sendBackup: (name) => shell.handBackup(name, said("backupDone"), true),
    pickBackup: () => shell.pickBackup(said("backupPicked")),
    place: shell.place,  // the file chosen once for the daily backup; an iPhone has none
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

  document.addEventListener("click", (event) => {
    if (!event.target.closest || !event.target.closest("[data-test-details]")) return;
    event.preventDefault();
    shell.details();
  });

  // On Android the browser hands Back over to the app (shell.js), and none of iOS's way below is needed.
  const handed = Boolean(shell.handsBack);
  if (handed) shell.listen();

  // --- sliding back from the edge, and Home (the owner, 19 Dec 2026) ---
  // iOS's slide goes through every page that was opened, in order. It must do what the arrow does instead (phone.js,
  // phoneBack: closes a sheet, goes a step back in a visit, or to the screen before). So each page, once touched, gets a second
  // place in the history: sliding back comes to the first one, still on this page, and the arrow's work is done from there.
  if (window.parent !== window.top) return;  // a paper shown inside a page has no going back
  shell.begins();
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
  if (!handed) ["touchend", "click", "keydown"].forEach((name) => document.addEventListener(name, arm, { capture: true, passive: true }));
  if (!handed) window.addEventListener("popstate", (event) => {
    if (!event.state || event.state.opdproFirst !== true || !window.NewOPD || !window.NewOPD.phoneBack) return;
    arm();
    try { window.NewOPD.phoneBack(); } catch { window.history.go(-2); }  // whatever is wrong on a page: to the one before it
  });
  const home = new URL("./p/", window.top.location.href).pathname;
  const inProgram = (address) => (address.startsWith(home) || address.startsWith("http") ? address : home + address.replace(/^\//, ""));

  // Back on Android, by the swipe or the key (the owner, 26 Dec 2026: "when we swipe the screen for back, it is slow"). Through the
  // history Chrome first slides a picture of the page before over this one, and only then is the page told and can open the right one;
  // and a second swipe with no touch in between left the app. Handed over it does at once what the arrow does, however often. A way back
  // is a way back through the history too, to the place where that screen was opened, so that nothing is left behind the main screen.
  function takeBack(lead) {
    const steps = window.navigation;
    let refused = false;
    const bare = (address) => new URL(address, window.location.href).href.split("#")[0];
    const behind = (address) => steps.entries().slice(0, steps.currentEntry.index).reverse().find((one) => one.url && bare(one.url) === bare(address));
    const onward = window.NewOPD.go;
    const wayBack = (address) => {
      const there = refused ? null : behind(address);
      if (!there) return false;
      const { pathname, search } = new URL(there.url);
      lead(pathname + search);
      const { committed, finished } = steps.traverseTo(there.key);
      finished.catch(() => {});
      // When Android has closed the app and it is opened again, Chrome brings the old history back, but refuses to go to the places in it
      // ("Invalid key", 26 Dec 2026): the tap was lost. Then the page is opened anew. Any other problem: another way was taken meanwhile.
      committed.catch((problem) => { if (problem.name === "InvalidStateError") { refused = true; lead(null); onward(address); } });
      return true;
    };
    window.NewOPD.go = (address) => { if (!wayBack(inProgram(address))) onward(address); };
    steps.addEventListener("navigate", (event) => {  // a link to the main screen
      if (refused || event.navigationType !== "push" || !event.cancelable || event.formData || event.destination.sameDocument || bare(event.destination.url) !== bare(home) || !behind(home)) return;
      event.preventDefault();
      window.setTimeout(() => wayBack(home));
    });
    document.addEventListener("cancel", (event) => {  // an open sheet, which closes by itself on Back; not under one of the app's own
      if (event.target.tagName === "DIALOG" && shell.shut()) event.preventDefault();
      shell.sheetShut();
    }, true);
    shell.arrived();
  }
  document.addEventListener("DOMContentLoaded", () => {
    const phone = window.OPDPro;
    if (!phone) return;
    let led = null;  // where a way back through the history was told to end (takeBack)
    const told = () => { shell.left = { at: here(), up: led || (document.body.dataset.place === "home" ? here() : inProgram(phone.upAddress())) }; };
    told();
    window.addEventListener("pagehide", told);
    if (handed) takeBack((address) => { led = address; });
    const arrow = document.querySelector(".bar [data-back-button]");
    if (arrow && !document.querySelector(".nav")) {  // the screens without the places along the bottom
      const button = Object.assign(document.createElement("a"), { className: "icon-btn", href: home, innerHTML: phone.ic("home", 22) });
      button.setAttribute("aria-label", "Home");
      arrow.after(button);
    }
  });
})();
