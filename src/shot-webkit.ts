// A screenshot of the page in WebKitGTK, the desktop app's engine, on a screen at the owner's scale:
// what the owner sees. Firefox (shot.ts) draws some things fine that WebKitGTK breaks (thin lines,
// rotated or scaled layers), and at 1.25 WebKit draws at 2x and GTK shrinks it, so a change to the
// look is checked here before it's called done.
//   npm run -s shot:webkit -- [project dir] [--out /tmp/cockpit-webkit.png] [--size 1400x900] [--scale 1|1.25|2]
//                             [--dark] [--query "tab=git"] [--js "document.querySelector('…').click()" --wait 1000]...
// --size is in CSS pixels; the picture is that times --scale. --js steps run in order once the page
// has settled, each followed by its --wait (ms). The screen is a headless GNOME Shell of its own
// (screen.ts): needs no display, and leaves the owner's desktop alone.

import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { startServer } from "./headless.ts";
import { runScreen } from "./screen.ts";

const args = process.argv.slice(2);
const flag = (k: string, d: string) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const valued = new Set(["--out", "--size", "--scale", "--query", "--js", "--wait"]);
const dir = resolve(args.find((a, i) => !a.startsWith("--") && !valued.has(args[i - 1])) ?? ".");
const out = resolve(flag("--out", join(tmpdir(), "cockpit-webkit.png")));
const [width, height] = flag("--size", "1400x900").split("x").map(Number);
const scale = Number(flag("--scale", "1"));
const steps: { js: string; wait: number }[] = [];
args.forEach((a, i) => { if (a === "--js") steps.push({ js: args[i + 1], wait: args[i + 2] === "--wait" ? Number(args[i + 3]) : 500 }); });

const srv = await startServer(dir);
try {
  const r = await runScreen({ url: srv.link, scale, width, height, dark: args.includes("--dark"), scenes: [{ name: "shot", query: flag("--query", ""), steps, out }] });
  const errs = [...r.errors, ...r.scenes.flatMap((s) => s.errors)];
  if (errs.length) console.error(errs.join("\n"));
  if (!r.scenes[0]?.out || r.errors.length) process.exitCode = 1;
  else console.log(out);
} catch (e) {
  console.error((e as Error).message); process.exitCode = 1;
} finally { await srv.close(); }
