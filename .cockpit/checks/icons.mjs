// One icon set. Every icon on the page is a Lucide icon from web/src/lib/icons.ts, drawn by
// <Icon> (components/ui/Icon.svelte) or iconSvg() where markup is built as text. Hand-drawn SVG
// icons were each made on their own grid with their own line weight: side by side they looked
// cheap (1px rings breaking into grey bits at 16px, chevrons in three sizes).
// Also: the spinner is the one .spin rule in app.css, turned by its gradient angle, never rotated
// as a box (WebKitGTK resamples a rotated layer: a 12px ring came out lumpy).
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");
const web = join(root, "web/src");
const files = readdirSync(web, { withFileTypes: true, recursive: true })
  .filter((e) => e.isFile() && /\.(svelte|ts|css)$/.test(e.name)).map((e) => join(e.parentPath, e.name));

// The <svg>s that aren't icons, each with why.
const ALLOWED = {
  "web/src/lib/icons.ts": "the icon set itself",
  "web/src/components/ui/Icon.svelte": "draws the set's icons",
  "web/src/lib/graph.ts": "the commit graph, drawn per row: a chart, not an icon",
  "web/src/components/Chat.svelte": "the context meter (a ring filled to a percentage): a chart, not an icon",
  "web/src/components/Header.svelte": "the window's minimize/maximize/close, drawn as GNOME's own (libadwaita) so the title bar matches the desktop",
};

const bad = [];
for (const f of files) {
  const rel = relative(root, f), src = readFileSync(f, "utf8"), at = (i) => `${rel}:${src.slice(0, i).split("\n").length}`;
  if (!f.endsWith(".css")) {
    const svgs = [...src.matchAll(/<svg\b/g)];
    // Chat.svelte and Header.svelte may hold their one known non-icon; any more is a new icon
    const room = rel === "web/src/components/Chat.svelte" ? 1 : rel === "web/src/components/Header.svelte" ? 3 : ALLOWED[rel] ? Infinity : 0;
    for (const m of svgs.slice(room)) bad.push(`${at(m.index)}: a hand-drawn <svg>. Use <Icon name="…"> (components/ui/Icon.svelte); add the icon to web/src/lib/icons.ts from Lucide if it's missing (or say in .cockpit/checks/icons.mjs why this isn't an icon).`);
  } else {
    for (const m of src.matchAll(/\.spin\b[^{}]*\{[^{}]*transform:rotate/g)) bad.push(`${at(m.index)}: the spinner turned as a box. It turns its gradient (--spin-a): see the .spin rule.`);
  }
}
if (bad.length) { console.log(bad.join("\n")); console.log(`\n${bad.length} icon(s) outside the set`); process.exit(1); }
console.log("every icon comes from the one set (lib/icons.ts, Lucide) through <Icon> or iconSvg()");
