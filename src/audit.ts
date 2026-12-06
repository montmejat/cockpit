// What will look broken on the owner's screens, found in WebKitGTK at each of their scales: lines
// between pixels, blurry layers, icons off the grid, fractional font sizes, cut-off text. Each scene
// of .cockpit/checks/scenes.mjs is opened on a screen of its own (screen.ts) and measured there
// (audit-page.js).
//   npm run -s audit -- [project dir] [--scales 1,1.25] [--scenes home,git] [--dark] [--shots dir] [--json] [--no-build]
// The project defaults to cockpit's own checkout. --shots keeps each scene's picture (<scene>@<scale>.png).
// Without --no-build it builds its own copy of the page, so web/dist can be rebuilt meanwhile.

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { startServer } from "./headless.ts";
import { runScreen, type Scene } from "./screen.ts";

type Hit = { n: number; detail: string };
type PageAudit = { scale: number; dpr: number; checked: number; rules: Record<string, Record<string, Hit>> };

export const RULES: Record<string, string> = {
  "line-off-grid": "lines that fall between screen pixels: drawn as two half-grey pixels",
  "line-width": "lines of a fractional width",
  "layer-off-grid": "scrolling or moved boxes off WebKit's pixel grid: resampled, their text blurs",
  "text-in-scaled-layer": "text in a scaled, rotated or filtered layer: resampled",
  "icon-off-grid": "icons that don't start on a screen pixel: their lines smear",
  "icon-size": "icons of a fractional size",
  "font-size": "text at a fractional font size",
  "text-clipped": "text cut off without an ellipsis",
};

const args = process.argv.slice(2);
const flag = (k: string, d: string) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const valued = new Set(["--scales", "--scenes", "--shots"]);
const root = resolve(import.meta.dirname, "..");
const dir = resolve(args.find((a, i) => !a.startsWith("--") && !valued.has(args[i - 1])) ?? root);
const scales = flag("--scales", "1,1.25").split(",").map(Number);
const only = flag("--scenes", "");
const shots = args.includes("--shots") ? resolve(flag("--shots", "")) : "";
const audit = readFileSync(join(import.meta.dirname, "audit-page.js"), "utf8");

const { scenes } = await import(join(root, ".cockpit/checks/scenes.mjs"));
let list: Scene[] = scenes(dir);
if (only) list = list.filter((s) => only.split(",").includes(s.name));
if (shots) mkdirSync(shots, { recursive: true });

const tmp = mkdtempSync(join(tmpdir(), "cockpit-audit-"));
if (!args.includes("--no-build")) {
  try {
    execFileSync(join(root, "node_modules/.bin/vite"), ["build", "--config", "web/vite.config.ts", "--outDir", join(tmp, "web"), "--emptyOutDir", "--logLevel", "error"], { cwd: root, stdio: "pipe" });
  } catch (e: any) { console.log("the page doesn't build:\n" + (e.stderr || e.message)); rmSync(tmp, { recursive: true, force: true }); process.exit(1); }
  process.env.COCKPIT_WEB = join(tmp, "web");
}

// rule → element → what was found, at which scales and in which scenes
const found = new Map<string, Map<string, { detail: string; at: Map<number, number>; scenes: Set<string> }>>();
const problems: string[] = [];
const srv = await startServer(dir);
try {
  for (const scale of scales) {
    const r = await runScreen({
      url: srv.link, scale, dark: args.includes("--dark"), audit,
      scenes: list.map((s) => ({ ...s, out: shots ? join(shots, `${s.name}@${scale}.png`) : undefined })),
    });
    problems.push(...r.errors.map((e) => `@${scale}: ${e}`));
    for (const sc of r.scenes) {
      problems.push(...sc.errors.map((e) => `${sc.name}@${scale}: ${e}`));
      const a = sc.audit as PageAudit | undefined;
      if (!a) continue;
      for (const [rule, els] of Object.entries(a.rules)) {
        const byEl = found.get(rule) ?? found.set(rule, new Map()).get(rule)!;
        for (const [el, hit] of Object.entries(els)) {
          const f = byEl.get(el) ?? byEl.set(el, { detail: `${hit.detail} @${scale}`, at: new Map(), scenes: new Set() }).get(el)!;
          f.at.set(scale, Math.max(f.at.get(scale) ?? 0, hit.n));
          f.scenes.add(sc.name);
        }
      }
    }
  }
} catch (e) {
  problems.push((e as Error).message);
} finally {
  await srv.close();
  rmSync(tmp, { recursive: true, force: true });
}

if (args.includes("--json")) {
  const json = Object.fromEntries([...found].map(([rule, els]) => [rule, Object.fromEntries([...els].map(([el, f]) => [el, { detail: f.detail, at: Object.fromEntries(f.at), scenes: [...f.scenes] }]))]));
  console.log(JSON.stringify({ scales, rules: json, problems }, null, 1));
} else {
  const total = (els: Map<string, { at: Map<number, number> }>, s: number) => [...els.values()].reduce((n, f) => n + (f.at.get(s) ?? 0), 0);
  const order = [...found].sort((a, b) => b[1].size - a[1].size);
  for (const [rule, els] of order) {
    console.log(`\n${rule}: ${RULES[rule] ?? ""}`);
    console.log(`  ${els.size} kinds of element; ` + scales.map((s) => `${total(els, s)} at ${s}x`).join(", "));
    const top = [...els].sort((a, b) => Math.max(...b[1].at.values()) - Math.max(...a[1].at.values()));
    for (const [el, f] of top.slice(0, 12))
      console.log(`  ${scales.map((s) => String(f.at.get(s) ?? "-").padStart(3)).join(" ")}  ${el}  — ${f.detail}  [${[...f.scenes].slice(0, 4).join(", ")}${f.scenes.size > 4 ? "…" : ""}]`);
    if (top.length > 12) console.log(`  … ${top.length - 12} more`);
  }
  if (!found.size) console.log("nothing off the grid");
  console.log(`\nscales ${scales.join(", ")}; ${list.length} scenes`);
}
if (problems.length) { console.error("\n" + problems.join("\n")); process.exitCode = 1; }
