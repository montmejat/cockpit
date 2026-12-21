// The page used the way the owner uses it, to catch what only shows in real use: a workspace of
// six projects in a headless Firefox (temp repos, a throwaway server and state, src/headless.ts).
//   1. it stays responsive: every request ends within 5 s, all live streams share one WebSocket
//      (/api/live, web/src/lib/live.ts). WebKitGTK keeps 6 connections to a server: a socket per
//      project took them all and every other request waited for good.
//   2. each tab goes quiet once loaded: no URL asked over and over, no spinner left turning (the
//      merge requests' $effect read its own `loading` flag and reloaded without end).
//   3. the page's settings survive a restart: the desktop app gets a new port at each start, so
//      localStorage is lost; the server keeps them (src/page-settings.ts).
//   4. with the chat in the middle, its scrollbar sits at the window's far right, its text in a
//      reading column (main.chatmid in web/src/app.css).
// Run with: node --import tsx .cockpit/checks/use-cases.mjs
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { openPage } from "../../src/headless.ts";

const SLOW = 5000, WATCH = 10_000, REPEATS = 3;
const TABS = [ // [what, query]: the main tabs and panels, as scenes.mjs opens them
  ["the home page", ""], ["the files tab", "tab=files"], ["the git panel", "tab=git"], ["the project panel", "tab=project"],
  ["the merge requests", "tab=mrs"], ["the guardrails page", "tab=guardrails"],
];

const tmp = mkdtempSync(join(tmpdir(), "cockpit-uses-")), bad = [];
const quit = (code) => { rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); process.exit(code); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Its own build of the page: web/dist may be being rebuilt beside it (the "Page builds" check).
const root = resolve(import.meta.dirname, "../..");
process.env.COCKPIT_WEB = join(tmp, "web");
try { execFileSync(join(root, "node_modules/.bin/vite"), ["build", "--config", "web/vite.config.ts", "--outDir", join(tmp, "web"), "--emptyOutDir", "--logLevel", "error"], { cwd: root, stdio: "pipe" }); }
catch (e) { console.log("the page doesn't build:\n" + (e.stderr || e.message)); quit(1); }

// Six small repositories with a commit and a folder each, no remote, as one workspace.
const projects = ["alpha", "beta", "gamma", "delta", "epsilon", "zeta"].map((name) => {
  const dir = join(tmp, name), git = (...a) => execFileSync("git", ["-C", dir, "-c", "user.name=check", "-c", "user.email=check@localhost", ...a], { stdio: "pipe" });
  mkdirSync(join(dir, "src"), { recursive: true });
  execFileSync("git", ["init", "-q", dir]);
  writeFileSync(join(dir, "package.json"), "{}\n");
  writeFileSync(join(dir, "src", "main.ts"), `export const name = "${name}";\n`);
  git("add", "."); git("commit", "-qm", "start");
  return dir;
});
const ws = join(tmp, "ws");
mkdirSync(ws);
writeFileSync(join(ws, "workspace.json"), JSON.stringify({ projects }));

// What a page asks for: each request's start and end, and the WebSockets it opens. Set before it loads.
async function track(page) {
  const reqs = new Map(); // request → { url, start, end }
  await page.evaluateOnNewDocument(() => {
    const W = window.WebSocket;
    window.__sockets = [];
    window.WebSocket = class extends W { constructor(url, ...rest) { super(url, ...rest); window.__sockets.push(String(url)); } };
  });
  const name = (r) => r.method() + " " + r.url().replace(/[?&]token=[^&]*/, "");
  page.on("request", (r) => { if (!r.url().startsWith("data:")) reqs.set(r, { url: name(r), start: Date.now() }); });
  const end = (r) => { const x = reqs.get(r); if (x && !x.end) x.end = Date.now(); };
  page.on("requestfinished", end); page.on("requestfailed", end);
  return reqs;
}

// Loads `query` in a new tab of the browser, lets it settle, watches it WATCH ms, and says what's off.
async function tab(browser, link, what, query, o = {}) {
  const page = await browser.newPage();
  try {
    await page.setViewport({ width: o.width ?? 1400, height: 900 });
    const reqs = await track(page);
    if (o.local) await page.evaluateOnNewDocument((kv) => { for (const [k, v] of kv) localStorage.setItem(k, v); }, o.local);
    await page.goto(link + (query ? "&" + query : ""), { waitUntil: "networkidle0", timeout: 20_000 }).catch(() => {});
    if (o.then) return await o.then(page);
    const from = Date.now();
    await sleep(WATCH);
    const now = Date.now(), seen = new Map();
    for (const x of reqs.values()) {
      if (!x.end && now - x.start > SLOW) bad.push(`${what}: ${x.url} still pending after ${Math.round((now - x.start) / 1000)} s; a request that never ends is the 6-connection limit at work (web/src/lib/live.ts, src/live-mux.ts) or a server route that never answers.`);
      else if (x.end && x.end - x.start > SLOW) bad.push(`${what}: ${x.url} took ${((x.end - x.start) / 1000).toFixed(1)} s; it waited for a free connection, or its route is slow (find it in src/project-server.ts).`);
      if (x.start >= from && !x.url.endsWith("/api/live")) seen.set(x.url, (seen.get(x.url) ?? 0) + 1);
    }
    for (const [url, n] of seen) if (n > REPEATS) bad.push(`${what}: ${url} asked ${n} times in ${WATCH / 1000} s after the page settled: a loop. Look for an $effect that reads state its own load changes (untrack it, as MrList.svelte does).`);
    const spins = await page.evaluate(() => [...document.querySelectorAll(".spin")].filter((e) => e.checkVisibility?.() ?? e.offsetParent).map((e) => (e.closest("[class]:not(.spin)")?.className || e.parentElement?.tagName || "?").toString().trim()));
    if (spins.length) bad.push(`${what}: ${spins.length} spinner(s) still turning ${WATCH / 1000} s after the page settled (in .${spins.join(", .")}): something it waits for never comes back.`);
    const sockets = await page.evaluate(() => window.__sockets ?? []);
    const lives = sockets.filter((u) => new URL(u).pathname === "/api/live").length;
    if (lives > 1) bad.push(`${what}: ${lives} WebSockets to /api/live; the live streams must share one (web/src/lib/live.ts).`);
    if (sockets.length > 2) bad.push(`${what}: ${sockets.length} WebSockets (${[...new Set(sockets.map((u) => new URL(u).pathname))].join(", ")}); WebKitGTK counts each among its 6 connections per server: put the stream on /api/live (src/live-mux.ts).`);
  } finally { await page.close().catch(() => {}); }
}

// 1, 2 and 4: one server, one browser, a tab for each of the page's main tabs, side by side.
async function inUse() {
  const { page, close, link } = await openPage(ws, { query: "tab=files" });
  try {
    await page.close().catch(() => {});
    const browser = page.browser();
    await Promise.all(TABS.map(([what, query]) => tab(browser, link, what, query)));
    // 4: the chat in the middle of a wide window: the list scrolls the whole width, the text doesn't.
    await tab(browser, link, "the chat in the middle", "", { width: 1800, local: [["cockpit-chat-mid", "1"], ["cockpit-right-open", "1"]], then: async (p) => {
      if (!(await p.waitForSelector("main.chatmid #right .chat .msgs", { timeout: 10_000 }).catch(() => null))) return bad.push("the chat in the middle: no main.chatmid #right .chat .msgs with cockpit-chat-mid=1 (App.svelte, Chat.svelte).");
      const m = await p.evaluate(() => {
        const right = document.querySelector("#right").getBoundingClientRect();
        const msgs = [...document.querySelectorAll("#right .chat:not(.hide) > .msgs:not(.hide)")][0] ?? document.querySelector("#right .chat .msgs");
        const r = msgs.getBoundingClientRect(), cs = getComputedStyle(msgs);
        return { right: right.right, msgs: r.right, text: msgs.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) };
      });
      if (Math.abs(m.msgs - m.right) > 1) bad.push(`the chat in the middle: its messages end ${Math.round(m.right - m.msgs)}px left of #right's edge, so the scrollbar floats in the page; .msgs must span #right (main.chatmid rules in web/src/app.css).`);
      if (m.text > 841) bad.push(`the chat in the middle: its text column is ${Math.round(m.text)}px wide, more than the 840px reading width (main.chatmid in web/src/app.css).`);
    } });
  } finally { await close(); }
}

// 3: a setting changed in the page, then cockpit started again on another port with the same state
// folder, opened in a browser that never saw it.
async function restart() {
  const state = join(tmp, "state"), file = join(state, "page-settings.json");
  const kept = () => { try { return JSON.parse(readFileSync(file, "utf8"))["cockpit-chat-mid"]; } catch { return undefined; } };
  const first = await openPage(ws, { state });
  let port1;
  try {
    port1 = new URL(first.link).port;
    const button = await first.page.waitForSelector('button[aria-label^="Chat to the middle"]', { timeout: 15_000 }).catch(() => null);
    if (!button) return bad.push('restart: no "Chat to the middle" button in the chat (Chats.svelte); the check uses it to change a setting.');
    await button.click();
    if (!(await first.page.waitForSelector("main.chatmid", { timeout: 3000 }).catch(() => null))) return bad.push("restart: the chat didn't move to the middle when asked (setChatMid in web/src/lib/state.svelte.ts).");
    for (let i = 0; i < 30 && kept() !== "1"; i++) await sleep(100);
    if (kept() !== "1") return bad.push(`restart: the page didn't send cockpit-chat-mid to the server within 3 s (store.set → POST api/settings in web/src/lib/state.svelte.ts); ${existsSync(file) ? "page-settings.json has " + readFileSync(file, "utf8").slice(0, 200) : "no page-settings.json in the state folder"}.`);
  } finally { await first.close(); }
  const second = await openPage(ws, { state });
  try {
    if (new URL(second.link).port === port1) bad.push("restart: the second server got the same port; the check can't tell localStorage from the server's copy.");
    if (!(await second.page.waitForSelector("main.chatmid", { timeout: 10_000 }).catch(() => null)))
      bad.push(`restart: the chat was put in the middle, cockpit started again (new port, same state: page-settings.json has cockpit-chat-mid=${kept()}), and it's back on the side; the server's settings don't reach the page (page() in src/project-server.ts, store.get in web/src/lib/state.svelte.ts).`);
  } finally { await second.close(); }
}

const t0 = Date.now();
try { await Promise.all([inUse(), restart()]); }
catch (e) { console.log(String(e?.stack ?? e)); quit(1); }
if (bad.length) console.log(bad.join("\n"));
console.log(`${bad.length ? bad.length + " problem(s)" : "a workspace of 6 stays responsive and quiet, settings survive a restart, the centred chat scrolls at the edge"} (${Math.round((Date.now() - t0) / 1000)} s)`);
quit(bad.length ? 1 : 0);
