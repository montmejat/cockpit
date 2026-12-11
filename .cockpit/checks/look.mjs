// The page looks right on the owner's screens (1x and 1.25x): every scene of scenes.mjs is opened in
// WebKitGTK on a screen of that scale and measured (src/audit.ts): lines between screen pixels,
// fractional line widths, blurry layers, text in scaled layers, icons of a fractional size,
// fractional font sizes, text cut off. Nothing may be off: a line that can't be put on the grid is
// drawn as a fill instead (a tint, a shadow), never as a hairline between two pixels.
// The project shown is a frozen sample (test/fixtures/look), so the counts don't move with
// cockpit's own files.
// Run with: node .cockpit/checks/look.mjs [--shots dir]
// Needs gnome-shell and WebKitGTK 6 (src/screen.ts); where WebKit's sandbox can't start (Ubuntu 24.04
// without an AppArmor profile), set WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS=1.
import { execFileSync } from "node:child_process";
import { appendFileSync, cpSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// rule: { scale: most findings allowed }. Lower a number when you fix some; never raise it.
const KNOWN = {
  "line-off-grid": { 1: 0, 1.25: 0 },
  "line-width": { 1: 0, 1.25: 0 },
  "layer-off-grid": { 1: 0, 1.25: 0 },
  "text-in-scaled-layer": { 1: 0, 1.25: 0 },
  "icon-size": { 1: 0, 1.25: 0 },
  "font-size": { 1: 0, 1.25: 0 },
  "text-clipped": { 1: 0, 1.25: 0 },
};

const root = resolve(import.meta.dirname, "../..");
const args = process.argv.slice(2);
// A fixed place, so the path the page shows (and so its layout) is the same on every run.
const base = join(tmpdir(), "cockpit-look"), dir = join(base, "sample");
rmSync(base, { recursive: true, force: true });
mkdirSync(base, { recursive: true });
cpSync(join(root, "test/fixtures/look"), dir, { recursive: true });
// A history of one commit made three hours ago ("3 hours ago" on every run), then changes not yet
// committed, for the git panel and the files tree.
const when = new Date(Date.now() - 3 * 3600_000).toISOString();
const env = { ...process.env, GIT_AUTHOR_NAME: "Sample", GIT_AUTHOR_EMAIL: "sample@example.com", GIT_COMMITTER_NAME: "Sample", GIT_COMMITTER_EMAIL: "sample@example.com", GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when };
const git = (...a) => execFileSync("git", ["-C", dir, ...a], { env, stdio: "pipe" });
git("init", "-q", "-b", "main");
git("add", "-A");
git("commit", "-q", "-m", "A sample project for the look check");
appendFileSync(join(dir, "src/serve.ts"), "// a change not yet committed\n");
appendFileSync(join(dir, "NOTES.md"), "A new file.\n");

let out;
try {
  out = execFileSync(process.execPath, ["--import", "tsx", join(root, "src/audit.ts"), dir, "--json", ...(args.includes("--shots") ? ["--shots", args[args.indexOf("--shots") + 1]] : [])],
    { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 << 20, timeout: 900_000 });
} catch (e) {
  console.log((e.stdout || "").slice(-2000) + "\n" + (e.stderr || e.message).slice(-3000));
  process.exit(1);
} finally {
  rmSync(base, { recursive: true, force: true });
}

const r = JSON.parse(out), bad = [], lower = [];
if (r.problems?.length) bad.push("the page didn't open everywhere:\n  " + r.problems.join("\n  "));
for (const [rule, byScale] of Object.entries(KNOWN)) {
  const els = r.rules[rule] ?? {};
  for (const [scale, most] of Object.entries(byScale)) {
    const items = Object.entries(els).map(([el, f]) => [el, f.at[scale] ?? 0, f]).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]);
    const n = items.reduce((s, [, k]) => s + k, 0);
    if (n > most) bad.push(`${rule} at ${scale}x: ${n}, at most ${most}\n` + items.slice(0, 8).map(([el, k, f]) => `  ${k}× ${el}: ${f.detail} [${f.scenes.join(", ")}]`).join("\n"));
    else if (n < most) lower.push(`${rule} at ${scale}x: ${n} (allowed ${most})`);
  }
}
for (const rule of Object.keys(r.rules)) if (!(rule in KNOWN)) bad.push(`a new rule, ${rule}: give it its counts in KNOWN`);
if (lower.length) console.log("Fewer than allowed now, lower KNOWN in .cockpit/checks/look.mjs:\n  " + lower.join("\n  "));
if (bad.length) { console.log("\n" + bad.join("\n\n") + "\n\nSee npm run -s audit -- --shots <dir> for every element and the pictures."); process.exit(1); }
console.log("the page looks right at 1x and 1.25x");
