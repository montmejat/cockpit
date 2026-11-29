// A screenshot of the page, so an agent can look at a UI change before calling it done.
//   npm run -s shot -- [project dir] [--query "file=src/ask.ts"] [--out /tmp/cockpit-shot.png] [--size 1400x900] [--dark]
//                      [--key Control+Backquote] [--click "css selector"] [--hover "css selector"]
//                      [--type "text"] [--wait 500] [--clip "css selector"] [--zoom 2]
//                      [--press "css selector"] [--move 60] [--release]
//                      [--local "key=value"]  (set in the page's localStorage before it loads)
// The steps (--key, --click, --hover, --type, --wait, --press, --move, --release) run in the order given, after the page has
// settled. --clip crops the picture to one element (--zoom scales it, to see borders and shadows).
// The page comes from a server of its own, in a headless Firefox (headless.ts). The folder can be a
// workspace's (one holding a workspace.json).

import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { KeyInput } from "puppeteer-core";
import { openPage } from "./headless.ts";

const args = process.argv.slice(2);
const flag = (k: string, d: string) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const dir = resolve(args.find((a, i) => !a.startsWith("--") && !args[i - 1]?.startsWith("--")) ?? ".");
const out = resolve(flag("--out", join(tmpdir(), "cockpit-shot.png")));
const [w, h] = flag("--size", "1400x900").split("x").map(Number);
const zoom = +flag("--zoom", "1");
// --local "key=value": the page's localStorage before it loads (a saved setting, a design trial's switch)
const local = args.flatMap((a, i) => (a === "--local" ? [args[i + 1]] : []));
const { page, close } = await openPage(dir, { query: flag("--query", ""), local, width: w, height: h, zoom, dark: args.includes("--dark") });
try {
  await new Promise((r) => setTimeout(r, 800));
  let mouse = { x: 0, y: 0 };
  for (let i = 0; i < args.length; i++) {
    const v = args[i + 1];
    if (args[i] === "--key") {
      const keys = v.split("+") as KeyInput[];
      for (const k of keys.slice(0, -1)) await page.keyboard.down(k);
      await page.keyboard.press(keys.at(-1)!);
      for (const k of keys.slice(0, -1).reverse()) await page.keyboard.up(k);
    } else if (args[i] === "--click") await page.click(v);
    else if (args[i] === "--hover") await page.hover(v);
    else if (args[i] === "--type") await page.keyboard.type(v);
    else if (args[i] === "--wait") await new Promise((r) => setTimeout(r, +v));
    // a drag: --press holds the mouse down on an element's middle, --move drags it by that many
    // pixels down (up if negative) in small steps, --release lets go (leave it out to see mid-drag)
    else if (args[i] === "--press") {
      const b = await (await page.$(v))?.boundingBox();
      if (!b) throw new Error("no element " + v);
      mouse = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
      await page.mouse.move(mouse.x, mouse.y); await page.mouse.down();
    } else if (args[i] === "--move") { mouse.y += +v; await page.mouse.move(mouse.x, mouse.y, { steps: 12 }); }
    else if (args[i] === "--release") await page.mouse.up();
    else continue;
    await new Promise((r) => setTimeout(r, 300));
  }
  const clip = args.includes("--clip") ? await page.$(flag("--clip", "")) : null;
  if (args.includes("--clip") && !clip) throw new Error("nothing matches " + flag("--clip", ""));
  await (clip ?? page).screenshot({ path: out as `${string}.png` });
  console.log(out);
} finally { await close(); }
