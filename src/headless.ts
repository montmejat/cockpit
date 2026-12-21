// Cockpit's page in a headless browser, from a server of its own (a free port, its own state and
// config folders, so the owner's server, history and settings are untouched), which never syncs a project's .cockpit/ (private.ts): for screenshots
// (shot.ts in Firefox, shot-webkit.ts in WebKitGTK) and the checks that look at the page (.cockpit/checks/workspace.mjs).

import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import puppeteer, { type Page } from "puppeteer-core";

const freePort = () => new Promise<number>((ok) => { const s = createServer().listen(0, "127.0.0.1", () => { const p = (s.address() as any).port; s.close(() => ok(p)); }); });

// Where the throwaway folders go. Ubuntu's Firefox is a snap, which can't read /tmp (it said
// "Could not find profile folder"): there, a folder it can reach.
function scratch() {
  if (!process.env.COCKPIT_FIREFOX && existsSync("/snap/firefox")) {
    const d = join(homedir(), "snap", "firefox", "common", "cockpit-shot");
    mkdirSync(d, { recursive: true });
    return d;
  }
  return tmpdir();
}

/** A cockpit server of its own for `dir` (a project or a workspace's folder): its link, its scratch folder, and how to stop it.
 *  `state`: a state folder to use and keep (a check that restarts cockpit gives the same one twice); else a throwaway one. */
export async function startServer(dir: string, o: { state?: string } = {}) {
  const tmp = mkdtempSync(join(scratch(), "cockpit-shot-")), port = await freePort(), root = resolve(import.meta.dirname, "..");
  mkdirSync(join(tmp, "home"));
  const server = spawn(process.execPath, ["--import", "tsx", join(root, "src/serve.ts"), dir, "--port", String(port)], {
    cwd: root, stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, COCKPIT_STATE: o.state ?? join(tmp, "state"), XDG_CONFIG_HOME: join(tmp, "config"), XDG_DATA_HOME: join(tmp, "data"), COCKPIT_TOKEN: "", COCKPIT_PRIVATE: "off" },
  });
  const close = async () => {
    const gone = new Promise((r) => (server.exitCode === null ? server.once("exit", r) : r(0)));
    server.kill();
    await Promise.race([gone, new Promise((r) => setTimeout(r, 3000))]);
    rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  };
  try {
    let log = "";
    const link = await new Promise<string>((ok, no) => {
      const t = setTimeout(() => no(new Error("the server didn't start:\n" + log)), 60_000);
      const read = (b: Buffer) => { log += b; const m = log.match(/on (http:\/\/\S+)/); if (m) { clearTimeout(t); ok(m[1].replace(/\/\/[^:/]+:/, "//127.0.0.1:")); } };
      server.stdout.on("data", read); server.stderr.on("data", read);
      server.on("exit", () => { clearTimeout(t); no(new Error("the server stopped:\n" + log)); });
    });
    return { link, tmp, close };
  } catch (e) { await close(); throw e; }
}

// `dir`: a project or a workspace's folder. `query` is added to the link (the page's own: file=…),
// `local` goes in its localStorage before it loads. `state`: as startServer's. `before` is given the
// page before it opens the link (to listen to its requests, or run a script in it first).
export async function openPage(dir: string, o: { query?: string; local?: string[]; width?: number; height?: number; zoom?: number; dark?: boolean; state?: string;
  before?: (page: Page) => unknown } = {}) {
  const firefox = process.env.COCKPIT_FIREFOX || "/usr/bin/firefox";
  if (!existsSync(firefox)) throw new Error(`no Firefox at ${firefox}: install it, or set COCKPIT_FIREFOX`);
  const srv = await startServer(dir, { state: o.state });
  let browser: Awaited<ReturnType<typeof puppeteer.launch>> | undefined;
  const close = async () => { await browser?.close().catch(() => {}); await srv.close(); };
  try {
    // Its own HOME: Firefox refuses to run as root in another user's (a CI container).
    browser = await puppeteer.launch({ browser: "firefox", executablePath: firefox, headless: true, userDataDir: join(srv.tmp, "profile"),
      env: { ...process.env, HOME: join(srv.tmp, "home") }, extraPrefsFirefox: { "ui.systemUsesDarkTheme": o.dark ? 1 : 0 } });
    const page = await browser.newPage();
    await page.setViewport({ width: o.width ?? 1400, height: o.height ?? 900, deviceScaleFactor: o.zoom ?? 1 });
    await o.before?.(page);
    if (o.local?.length) await page.evaluateOnNewDocument((kv: string[]) => { for (const x of kv) { const i = x.indexOf("="); localStorage.setItem(x.slice(0, i), x.slice(i + 1)); } }, o.local);
    await page.goto(srv.link + (o.query ? "&" + o.query : ""), { waitUntil: "networkidle0", timeout: 60_000 }).catch(() => {});
    return { page, close, link: srv.link };
  } catch (e) { await close(); throw e; }
}
