// Shared UI pieces stay shared. Tabs are made with web/src/components/ui/Tab.svelte, and the
// "raised" look (the picked tab or row: a card with a small shadow, no ring: lib/crisp.ts) is written once in
// web/src/app.css, in the `.raised,.seg.on` rule. Copies drift: the terminal's own tabs once had their
// ring clipped by their scroller and a focus outline on click, which the shared piece already handled.
// Switching project in a workspace is <ProjectPick>: the git panel and the guardrails page each had their own.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");
const web = join(root, "web/src");
const files = readdirSync(web, { withFileTypes: true, recursive: true })
  .filter((e) => e.isFile() && /\.(css|svelte)$/.test(e.name)).map((e) => join(e.parentPath, e.name));
const ui = join(web, "components/ui") + "/";

// Lists of the workspace's projects that aren't a switch, or have a reason to look otherwise.
const LISTS = {
  "Home.svelte": "a card per project, all shown",
  "Terminal.svelte": "where a new shell opens, inline in the terminal's bar",
};

const bad = [];
for (const f of files) {
  const src = readFileSync(f, "utf8"), at = (i) => `${relative(root, f)}:${src.slice(0, i).split("\n").length}`;
  if (f.endsWith(".svelte") && !f.startsWith(ui))
    for (const m of src.matchAll(/role="tab"/g)) bad.push(`${at(m.index)}: a hand-made tab. Use <Tab> from components/ui/Tab.svelte inside a .segs strip.`);
  if (f.endsWith(".svelte") && !f.startsWith(ui) && !LISTS[f.split("/").pop()])
    for (const m of src.matchAll(/\{#each projects\b|options=\{projects\b/g)) bad.push(`${at(m.index)}: its own list of projects. To switch project use <ProjectPick> from components/ui/ProjectPick.svelte (or say in .cockpit/checks/pieces.mjs why this one isn't a switch).`);
  // every rule that uses the raised shadow; only the shared one may
  for (const m of src.matchAll(/([^{}]*)\{([^{}]*var\(--shadow-raise\)[^{}]*)\}/g)) {
    const sel = m[1].replace(/\/\*[\s\S]*?\*\//g, "").trim();
    if (sel.startsWith(":root") || sel === ".raised,.seg.on") continue;
    bad.push(`${at(m.index + m[0].indexOf("{"))}: "${sel}" draws its own raised look. Add the class "raised" to the element (or use <Tab>) instead.`);
  }
}
// Every shared piece is on the specimen page (?specimen), where the look is judged as a whole.
// Confirm and Tooltips are mounted once for the whole page: the specimen asks and hovers instead.
const specimen = readFileSync(join(web, "components/Specimen.svelte"), "utf8");
for (const f of readdirSync(ui).filter((f) => f.endsWith(".svelte"))) {
  const name = f.replace(/\.svelte$/, "");
  if (["Confirm", "Tooltips", "Icon"].includes(name)) continue;
  if (!new RegExp(`<${name}[\\s/>]`).test(specimen)) bad.push(`web/src/components/Specimen.svelte: <${name}> (components/ui) isn't on the specimen page. Show it there, in its states.`);
}
if (bad.length) { console.log(bad.join("\n")); console.log(`\n${bad.length} copy(ies) of a shared piece: use components/ui/`); process.exit(1); }
console.log("tabs, project switches and the raised look come from components/ui and the one .raised rule");
