"use strict";
// Between the screens and the program (docs/IPHONE.md). Pages under p/ come from Python in the app's own worker; the app's files
// come from the version this device has INSTALLED, never from a newer one on the internet: a new version is used only when the
// doctor presses Install (shell.js, "use"). Should a new version not start, the one before it comes back by itself.
// This file is the one part the browser replaces by itself: keep it small, and able to serve every version still in use.
const BASE = new URL("./", self.location.href);
const PAGES = `${BASE.pathname}p/`;
const STATE = "opdpro-state";
const TRIES = 3;
const TEST_COPY = "";  // when this test copy was made (tools/make_app.py); "" in the app itself
const address = (name) => new URL(name, BASE).href;
const named = (version) => `opdpro-v${version}`;

// { current, previous, sure, tries }: sure once the current version has started well.
async function state(change) {
  const cache = await caches.open(STATE);
  const kept = await cache.match(address("state.json"));
  const now = kept ? await kept.json() : null;
  if (change === undefined) return now;
  const next = { ...now, ...change };
  await cache.put(address("state.json"), new Response(JSON.stringify(next)));
  return next;
}

const hex = async (bytes) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((one) => one.toString(16).padStart(2, "0")).join("");
async function fetched({ at, size, sha256 }) {
  const answer = await fetch(address(at), { cache: "no-store" });
  const bytes = await answer.arrayBuffer();
  if (!answer.ok || bytes.byteLength !== size || await hex(bytes) !== sha256) throw new Error(`${at} did not come whole`);
  return new Response(bytes, { headers: { "Content-Type": answer.headers.get("Content-Type") || "application/octet-stream", "Content-Length": String(size) } });
}
const tellAll = async (message) => {
  for (const client of await self.clients.matchAll({ type: "window", includeUncontrolled: true })) client.postMessage(message);
};

// The first time: the newest version, whole. Cut short, the next try goes on from the files that came.
async function firstTime() {
  const now = await state();
  const whole = now && await (await caches.open(named(now.current))).match(address("installed.json"));
  if (whole && TEST_COPY) await renewed(now.current, (await whole.json()).files);
  if (whole) return;
  const manifest = await (await fetch(address(`iphone.json?first=${Date.now()}`), { cache: "no-store" })).json();
  const cache = await caches.open(named(manifest.version));
  let done = 0;
  for (const [name, file] of Object.entries(manifest.files)) {
    if (!await cache.match(address(name))) await cache.put(address(name), await fetched(file));
    done += file.size;
    await tellAll({ kind: "loading", done, total: manifest.size });
  }
  await cache.put(address("installed.json"), new Response(JSON.stringify(manifest)));
  await state({ current: manifest.version, previous: null, sure: true, tries: 0 });
}
// A test copy that was put on a phone before: this file has another mark in each one, so the browser takes it anew by itself, and the
// files that changed come with it, all or none, for the next opening. The app itself never does this, and nor does a test copy that is
// offered a signed version: there the doctor presses Install, and the version before it stays as it is, to come back if need be.
async function renewed(version, have) {
  const manifest = await (await fetch(address(`iphone.json?first=${Date.now()}`), { cache: "no-store" })).json();
  if (manifest.signature) return;
  const fresh = [];
  for (const [name, file] of Object.entries(manifest.files)) {
    if (!have[name] || have[name].sha256 !== file.sha256) fresh.push([name, await fetched(file)]);
  }
  const cache = await caches.open(named(version));
  for (const [name, answer] of fresh) await cache.put(address(name), answer);
  await cache.put(address("installed.json"), new Response(JSON.stringify(manifest)));
}
self.addEventListener("install", (event) => event.waitUntil(firstTime().then(() => self.skipWaiting())));
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("message", ({ data, ports: [port] }) => {
  const work = async () => {
    if (data.kind === "use") {
      const now = await state();
      if (!await (await caches.open(named(data.version))).match(address("installed.json"))) throw new Error("That version is not whole.");
      if (now.current !== data.version) await state({ current: data.version, previous: now.current, sure: false, tries: 0 });
    } else if (data.kind === "started") {  // it runs: the versions before the last one may go
      const now = await state({ sure: true, tries: 0 });
      for (const name of await caches.keys()) {
        if (name.startsWith("opdpro-v") && name !== named(now.current) && name !== named(now.previous)) await caches.delete(name);
      }
      return now;
    }
    return state();
  };
  work().then((result) => port.postMessage({ result }), (problem) => port.postMessage({ problem: problem.message }));
});

async function appFile(name, request) {
  let now = await state();
  if (now && name === "" && !now.sure) {
    now = now.tries >= TRIES && now.previous ? await state({ current: now.previous, previous: null, sure: true, tries: 0 })
      : await state({ tries: now.tries + 1 });
  }
  if (now) {
    const cache = await caches.open(named(now.current));
    const found = await cache.match(address(name || "index.html"));
    if (found) return found;
    const whole = await cache.match(address("installed.json"));  // a file the browser has thrown away comes again
    const file = whole && (await whole.json()).files[name || "index.html"];
    if (file) {
      const fresh = await fetched(file);
      await cache.put(address(name || "index.html"), fresh.clone());
      return fresh;
    }
  }
  return fetch(request);
}

// The window whose program runs. A second one has none: opened by mistake, or the page the app was installed from, still open in the
// browser. That one never answers, so the first to say yes is taken: until 26 Dec 2026 all were waited for, and since the browser ends
// this file after half a minute of quiet, the first page after every pause came 2 seconds late.
let chosen = null;
const runs = (client) => new Promise((done) => {
  const channel = new MessageChannel();
  channel.port1.onmessage = ({ data }) => done(data);
  client.postMessage({ kind: "runs" }, [channel.port2]);
  setTimeout(() => done(false), 15000);  // a slow phone that has just been unlocked may need some seconds; one whose program does not run says so at once
});
async function appWindow() {
  const open = (await self.clients.matchAll({ type: "window", includeUncontrolled: true })).filter((client) => new URL(client.url).pathname === BASE.pathname);
  const before = open.find((client) => client.id === chosen);
  if (before) return before;
  const found = await Promise.any(open.map(async (client) => { if (await runs(client)) return client; throw new Error("not this one"); })).catch(() => null);
  chosen = found ? found.id : null;
  return found;
}

async function fromProgram(request) {
  const app = await appWindow();
  if (!app) return request.mode === "navigate" ? Response.redirect(BASE.href) : new Response("", { status: 503 });
  const headers = {};
  request.headers.forEach((value, name) => { headers[name] = value; });
  const body = request.method === "GET" || request.method === "HEAD" ? null : await request.arrayBuffer();
  const answer = await new Promise((done) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = (event) => done(event.data);
    app.postMessage({ kind: "ask", request: { method: request.method, url: request.url, mode: request.mode, headers, body } },
      body ? [channel.port2, body] : [channel.port2]);
  });
  const place = answer.headers.find(([name]) => name.toLowerCase() === "location");
  if (place && answer.status >= 300 && answer.status < 400) {
    return Response.redirect(new URL(place[1], request.url).href, answer.status);
  }
  const empty = answer.status === 204 || answer.status === 304;
  return new Response(empty ? null : answer.body, { status: answer.status, headers: answer.headers });
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (url.origin !== BASE.origin) return;
  const within = url.pathname.startsWith(BASE.pathname) ? url.pathname.slice(BASE.pathname.length) : null;
  if (within !== null && /^(iphone\.json|sw\.js|v\/.*)$/.test(within)) return;  // what is published, from the internet
  const fromPage = request.referrer && new URL(request.referrer).pathname.startsWith(PAGES);
  if (request.destination === "iframe" && (within === "" || within === "index.html")) {  // never the app inside itself
    event.respondWith(Response.redirect(new URL("p/", BASE).href));
    return;
  }
  if (url.pathname.startsWith(PAGES) || (fromPage && within !== "bridge.js")) event.respondWith(fromProgram(request));
  else if (within !== null) event.respondWith(appFile(within === "index.html" ? "" : within, request));
});
