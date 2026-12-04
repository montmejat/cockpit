// A screenshot of the page in WebKitGTK, the desktop app's engine: what the owner sees. Firefox
// (shot.ts) draws some things fine that WebKitGTK breaks (thin lines, rotated or scaled layers), so a
// change to the look is checked here before it's called done.
//   npm run -s shot:webkit -- [project dir] [--out /tmp/cockpit-webkit.png] [--size 1400x900] [--scale 1]
//                             [--query "tab=git"] [--js "document.querySelector('…').click()" --wait 1000]...
// --js steps run in order once the page has settled, each followed by its --wait (ms). --scale is
// the screen's (1, 2: GDK_SCALE; a fractional one is drawn at the next whole one). Needs a display
// (it opens a window for the shot) and python3-gi with WebKitGTK 6 (gir1.2-webkit-6.0).

import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { startServer } from "./headless.ts";

const args = process.argv.slice(2);
const flag = (k: string, d: string) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const dir = resolve(args.find((a, i) => !a.startsWith("--") && !args[i - 1]?.startsWith("--")) ?? ".");
const out = resolve(flag("--out", join(tmpdir(), "cockpit-webkit.png")));
const [w, h] = flag("--size", "1400x900").split("x").map(Number);
const scale = Math.max(1, Math.ceil(Number(flag("--scale", "1")) - 0.01));
const query = flag("--query", "");
const steps: string[] = [];
args.forEach((a, i) => { if (a === "--js") steps.push(args[i + 1], args[i + 2] === "--wait" ? args[i + 3] : "500"); });

const srv = await startServer(dir);
try {
  const py = spawn("python3", [join(import.meta.dirname, "webkit-shot.py"), srv.link + (query ? "&" + query : ""), out, String(w), String(h), ...steps], {
    env: { ...process.env, GDK_SCALE: String(scale) }, stdio: ["ignore", "inherit", "pipe"], timeout: 150_000,
  });
  let stderr = "";
  py.stderr.on("data", (b) => (stderr += b));
  const status = await new Promise<number | null>((ok) => py.on("close", ok));
  const errs = stderr.split("\n").filter((l) => l.trim() && !/dconf-WARNING|Gtk-WARNING|^\s*$/.test(l));
  if (errs.length) console.error(errs.join("\n"));
  if (status !== 0) { console.error(`webkit-shot failed (${status ?? py.signalCode})`); process.exitCode = 1; }
  else console.log(out);
} finally { await srv.close(); }
