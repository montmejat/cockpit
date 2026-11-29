// In a workspace every project can be reached on the pages that show one project at a time. Opens
// two small projects as a workspace in a headless Firefox and switches each of those pages to the
// second one. A page that shows a project belongs in PAGES.
// Run with: node --import tsx .cockpit/checks/workspace.mjs
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { openPage } from "../../src/headless.ts";

const PAGES = [
  // [what, how to open it, where it is, text that only the second project has there]
  ["the git panel", "tab=git", "#side", "only-in-beta-git.txt"],
  ["the guardrails page", "tab=guardrails", "#guardrails", "ONLY-IN-BETA.md"],
];

const tmp = mkdtempSync(join(tmpdir(), "cockpit-ws-")), bad = [];
const make = (name, files) => {
  const dir = join(tmp, name);
  mkdirSync(dir);
  execFileSync("git", ["init", "-q", dir]);
  for (const f of files) writeFileSync(join(dir, f), "{}\n");
  return dir;
};
// Its own build of the page: web/dist may be being rebuilt beside it (the "Page builds" check).
const root = resolve(import.meta.dirname, "../..");
process.env.COCKPIT_WEB = join(tmp, "web");
try { execFileSync(join(root, "node_modules/.bin/vite"), ["build", "--config", "web/vite.config.ts", "--outDir", join(tmp, "web"), "--emptyOutDir", "--logLevel", "error"], { cwd: root, stdio: "pipe" }); }
catch (e) { console.log("the page doesn't build:\n" + (e.stderr || e.message)); rmSync(tmp, { recursive: true, force: true }); process.exit(1); }
const ws = join(tmp, "both");
mkdirSync(ws);
writeFileSync(join(ws, "workspace.json"), JSON.stringify({ projects: [make("alpha", ["package.json"]), make("beta", ["package.json", "ONLY-IN-BETA.md", "only-in-beta-git.txt"])] }));

const quit = async (code) => { rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); process.exit(code); };
try {
  for (const [what, query, at, mark] of PAGES) {
    const { page, close } = await openPage(ws, { query });
    try {
      const has = (t) => page.waitForFunction((a, t) => document.querySelector(a)?.textContent.includes(t), { timeout: 8000 }, at, t).then(() => true, () => false);
      const pick = `${at} .projpick .mtrig`;
      if (!(await page.waitForSelector(pick, { timeout: 15000 }).catch(() => null))) { bad.push(`${what} has no <ProjectPick> (web/src/components/ui/ProjectPick.svelte): in a workspace only one project can be seen.`); continue; }
      if (await page.$eval(at, (e, t) => e.textContent.includes(t), mark)) { bad.push(`${what} shows beta's "${mark}" while it is on alpha.`); continue; }
      // From the keyboard, the owner's way: j opens the list, j goes to the next, Enter picks it.
      await page.focus(pick);
      for (const k of ["j", "j", "Enter"]) { await page.keyboard.press(k); await new Promise((r) => setTimeout(r, 150)); }
      if (!(await has(mark))) bad.push(`${what}: picking the second project (j, j, Enter on its name) doesn't show it.`);
    } finally { await close(); }
  }
} catch (e) { console.log(String(e?.stack ?? e)); await quit(1); }
if (bad.length) console.log(bad.join("\n")); else console.log("every project of a workspace can be reached");
await quit(bad.length ? 1 : 0);
