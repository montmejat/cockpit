// What agents read in a project, and what its CI enforces: found in the repo, nothing to set up.
//
// Each document says when each agent gets it:
//   always    loaded when a session starts
//   file      loaded with the files it is about (Cursor's globs, Claude's paths, a nested CLAUDE.md)
//   relevant  the agent sees its description and opens it when it fits (skills, Cursor rules)
//   look      never loaded: only read if the agent goes looking
// As Claude Code (code.claude.com/docs/en/memory) and Cursor (cursor.com/docs/context/rules) say it.
// Markdown in folders is grouped: one row per folder.

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, normalize, relative } from "node:path";
import { ARCH_DIR } from "./arch.ts";

export type When = "always" | "file" | "relevant" | "look";
export interface AgentDoc {
  path: string; // from the project's folder; outside it, from ~
  inside: boolean; // in the project (it opens in the editor)
  says: string; // what it is, in its own words
  lines: number;
  claude: When; cursor: When;
  globs?: string[]; hits?: number; // the files it is about, and how many there are
}
export interface DocFolder { dir: string; says: string; docs: { path: string; says: string }[] }
export interface CiJob { name: string; layer: "static" | "verification"; file: string; line: number; note: string }
export interface AgentDocs { docs: AgentDoc[]; folders: DocFolder[]; ci: CiJob[] }

// ---- reading a file once per version ---------------------------------------------------------

interface Text { mtime: number; text: string; lines: number; meta: Record<string, string>; says: string }
const cache = new Map<string, Text>();
function read(full: string): Text | null {
  try {
    const st = statSync(full);
    if (!st.isFile()) return null;
    const had = cache.get(full);
    if (had?.mtime === st.mtimeMs) return had;
    const text = readFileSync(full, "utf8"), { meta, body } = frontmatter(text);
    const t = { mtime: st.mtimeMs, text, lines: text.trimEnd().split("\n").length, meta, says: meta.description || (/^changelog\./i.test(basename(full)) ? "" : firstSentence(body)) };
    cache.set(full, t);
    return t;
  } catch { return null; }
}

// Frontmatter, as far as rules use it: `key: value`, and lists (`- a` lines or [a, b]) joined by commas.
export function frontmatter(text: string) {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/);
  const meta: Record<string, string> = {};
  if (!m) return { meta, body: text };
  const bare = (s: string) => s.trim().replace(/^(["'])(.*)\1$/, "$2");
  let key = "";
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^([\w-]+):\s*(.*)$/), item = line.match(/^\s*-\s+(.*)$/);
    if (kv) { key = kv[1]; meta[key] = kv[2].startsWith("[") ? kv[2].replace(/^\[|\]\s*$/g, "").split(",").map(bare).join(",") : bare(kv[2]); }
    else if (item && key) meta[key] = [meta[key], bare(item[1])].filter(Boolean).join(",");
    else if (key && /^\s+\S/.test(line)) meta[key] = `${meta[key]} ${line.trim()}`.replace(/^[>|]-?\s*/, "");
  }
  return { meta, body: text.slice(m[0].length) };
}

// The first sentence of prose: what a document says it is; its title when it opens with none.
export function firstSentence(body: string): string {
  const blocks = body.replace(/<!--[\s\S]*?-->/g, "").replace(/^(```|~~~)[\s\S]*?^\1.*$/gm, "").split(/\r?\n\s*\r?\n/);
  const plain = (s: string) => s.replace(/!\[[^\]]*\]\([^)]*\)/g, "").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/<[^>]+>/g, "").replace(/\*\*|__|`/g, "").replace(/\s+/g, " ").trim();
  let title = "";
  for (const b of blocks.slice(0, 12)) {
    title ||= plain(b.match(/^#\s+(.*)$/m)?.[1] ?? "");
    const p = plain(b.split("\n").filter((l) => !/^\s*(#|[-*+]\s|\d+\.\s|\||>|---)/.test(l)).join(" "));
    if (p.length < 12 || /^(date|authors?|branch|status|board|owner|updated|version)\s*:/i.test(p)) continue; // a header, not prose
    const s = p.match(/^.*?[.!?](?=\s+[A-Z0-9(]|$)/)?.[0] ?? p;
    return s.length > 160 ? s.slice(0, 158).replace(/\s+\S*$/, "") + "…" : s;
  }
  return title;
}

// ---- globs -----------------------------------------------------------------------------------

export function globRe(glob: string): RegExp {
  let re = "", depth = 0;
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*" && glob[i + 1] === "*") { i++; if (glob[i + 1] === "/") { i++; re += "(?:.*/)?"; } else re += ".*"; }
    else if (c === "*") re += "[^/]*";
    else if (c === "?") re += "[^/]";
    else if (c === "{") { depth++; re += "(?:"; }
    else if (c === "}" && depth) { depth--; re += ")"; }
    else if (c === "," && depth) re += "|";
    else re += c.replace(/[.+^$()|[\]\\{}]/g, "\\$&");
  }
  return new RegExp(`^${re}${")".repeat(depth)}$`);
}
// Split on commas, but not the ones in {a,b}.
const globList = (s: string | undefined) => (s ?? "").split(/,(?![^{]*\})/).map((g) => g.trim().replace(/^\.?\//, "")).filter(Boolean);
const hitsOf = (globs: string[], files: string[]) => { const res = globs.map(globRe); return files.filter((f) => res.some((r) => r.test(f))).length; };

// ---- the documents ---------------------------------------------------------------------------

const walk = (full: string): string[] => {
  try { return readdirSync(full, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(full, e.name)) : [join(full, e.name)])).sort(); } catch { return []; }
};

// `files`: the project's files (tracked or not, without the ignored ones). The places agents load
// from are looked at on disk: they are often ignored (.claude/).
export function agentDocs(root: string, files: string[], home = homedir()): AgentDocs {
  const docs = new Map<string, AgentDoc>();
  const add = (full: string, claude: When, cursor: When, globs: string[] = []) => {
    const t = read(full);
    if (!t || docs.has(full)) return;
    const rel = relative(root, full), inside = !rel.startsWith("..") && !isAbsolute(rel), fromHome = relative(home, full);
    docs.set(full, { path: inside ? rel : fromHome.startsWith("..") ? full : "~/" + fromHome, inside, says: t.says, lines: t.lines, claude, cursor,
      ...(globs.length ? { globs, hits: hitsOf(globs, files) } : {}) });
  };
  // A CLAUDE.md and what it imports (@path), four hops deep.
  const claude = (full: string, when: When, cursor: When = "look", hops = 0) => {
    const t = read(full);
    if (!t) return;
    add(full, when, cursor);
    if (hops >= 4) return;
    for (const m of t.text.replace(/^(```|~~~)[\s\S]*?^\1.*$/gm, "").replace(/`[^`\n]*`/g, "").matchAll(/(?:^|\s)@((?:~\/|\.{0,2}\/)?[\w./-]+\.\w+)/g)) {
      const p = m[1].startsWith("~/") ? join(home, m[1].slice(2)) : isAbsolute(m[1]) ? m[1] : join(dirname(full), m[1]);
      if (!docs.has(p)) claude(p, when, "look", hops + 1);
    }
  };
  const own = ["CLAUDE.md", ".claude/CLAUDE.md", "CLAUDE.local.md"];
  const above: string[] = [];
  for (let d = dirname(root); ; d = dirname(d)) { above.unshift(d); if (d === dirname(d)) break; }
  claude(join(home, ".claude/CLAUDE.md"), "always");
  for (const d of above) for (const f of ["CLAUDE.md", "CLAUDE.local.md"]) claude(join(d, f), "always");
  for (const f of own) claude(join(root, f), "always");
  // Claude Code reads AGENTS.md only when there is no CLAUDE.md here or above.
  const hasClaude = [...above.flatMap((d) => [join(d, "CLAUDE.md"), join(d, "CLAUDE.local.md")]), ...own.map((f) => join(root, f))].some((f) => existsSync(f));
  if (hasClaude) add(join(root, "AGENTS.md"), "look", "always");
  else claude(join(root, "AGENTS.md"), "always", "always");
  const memory = join(home, ".claude/projects", root.replace(/[^a-zA-Z0-9]/g, "-"), "memory/MEMORY.md");
  add(memory, "always", "look");
  if (docs.has(memory)) docs.get(memory)!.says = "Claude's own notes on this project, on this computer";
  // Cockpit's agent gets the summary, features and diagrams in its brief (chat-brief.ts).
  const arch = join(root, ARCH_DIR, "project.json");
  add(arch, "always", "look");
  if (docs.has(arch)) docs.get(arch)!.says = "Summary, features and diagrams, in cockpit's chat";

  for (const full of walk(join(root, ".claude/rules"))) {
    if (!full.endsWith(".md")) continue;
    const globs = globList(read(full)?.meta.paths);
    add(full, globs.length ? "file" : "always", "look", globs);
  }
  for (const full of walk(join(root, ".cursor/rules"))) {
    const m = read(full)?.meta ?? {}, globs = globList(m.globs);
    if (!full.endsWith(".mdc")) add(full, "look", "look"); // Cursor only reads .mdc there
    else if (m.alwaysApply === "true") add(full, "look", "always");
    else add(full, "look", globs.length ? "file" : m.description ? "relevant" : "look", globs);
  }
  add(join(root, ".cursorrules"), "look", "always");
  add(join(root, ".github/copilot-instructions.md"), "look", "look");
  for (const full of walk(join(root, ".claude/skills"))) if (basename(full) === "SKILL.md") add(full, "relevant", "look");
  // In a folder: with the files of that folder.
  for (const f of files) {
    const b = basename(f), dir = dirname(f);
    if (dir === "." || dir === ".claude" || docs.has(join(root, f))) continue;
    const here = files.includes(join(dir, "CLAUDE.md"));
    if (b === "CLAUDE.md" || b === "CLAUDE.local.md") add(join(root, f), "file", "look", [`${dir}/**`]);
    else if (b === "AGENTS.md") add(join(root, f), here ? "look" : "file", "file", [`${dir}/**`]);
  }

  // The rest of the markdown: at the top, one by one; in folders, by folder (docs/ by what's in it).
  const folders = new Map<string, DocFolder>();
  for (const f of files) {
    if (!/\.md$/i.test(f) || f.startsWith(ARCH_DIR + "/") || docs.has(join(root, f))) continue;
    const parts = f.split("/");
    if (parts.length === 1) { add(join(root, f), "look", "look"); continue; }
    const dir = parts[0] === "docs" && parts.length > 2 ? parts.slice(0, 2).join("/") : parts[0];
    if (!folders.has(dir)) folders.set(dir, { dir, says: read(join(root, dir, "README.md"))?.says ?? "", docs: [] });
    folders.get(dir)!.docs.push({ path: f, says: read(join(root, f))?.says ?? "" });
  }
  const weight: Record<When, number> = { always: 0, file: 1, relevant: 2, look: 3 };
  const first = (d: AgentDoc) => Math.min(weight[d.claude], weight[d.cursor]);
  return {
    docs: [...docs.values()].sort((a, b) => first(a) - first(b)),
    folders: [...folders.values()].sort((a, b) => b.docs.length - a.docs.length),
    ci: ciJobs(root, files),
  };
}

// ---- what CI enforces ------------------------------------------------------------------------

// Jobs that check something, by what their stage and name say: building and publishing aren't.
function layerOf(name: string, stage: string): CiJob["layer"] | null {
  const s = `${stage} ${name}`;
  if (/\b(publish|release|deploy)\b/i.test(stage)) return null;
  if (/hil|e2e|integration|tsan|asan|ubsan|saniti|simulat|fuzz|bench|smoke/i.test(s)) return "verification";
  if (/static|\blint|format|\bcheck|types?check|mypy|clippy|quality|analy|\btests?\b|unit|guardrail/i.test(s)) return "static";
  return null;
}

// GitLab's and GitHub's job files, read by their indentation (no YAML parser): enough for names,
// stages and what makes a job optional.
export function ciJobs(root: string, files: string[]): CiJob[] {
  const out: CiJob[] = [];
  const gitlab: string[] = [], texts = new Map<string, string>();
  const take = (f: string) => {
    const t = texts.has(f) || !files.includes(f) ? null : read(join(root, f));
    if (!t) return;
    gitlab.push(f); texts.set(f, t.text);
    for (const line of t.text.split("\n")) {
      const m = line.match(/^\s*(?:-\s*)?(?:local:\s*)?["']?\/?([\w./-]+\.ya?ml)["']?\s*$/);
      if (m) take(normalize(m[1]));
    }
  };
  take(".gitlab-ci.yml");
  type Block = { name: string; file: string; line: number; body: string };
  const blocks: Block[] = [];
  const split = (file: string, text: string, indent: string, from = 0) => {
    const re = new RegExp(`^${indent}([\\w.][^#\\s]*|"[^"]+"):\\s*(?:#.*)?$`);
    let cur: Block | null = null;
    text.split("\n").forEach((l, i) => {
      if (i < from) return;
      const m = l.match(re);
      if (m) blocks.push((cur = { name: m[1].replace(/"/g, ""), file, line: i + 1, body: "" }));
      else if (/^\S/.test(l) && !l.startsWith("#")) cur = null;
      else if (cur && !/^\s*#/.test(l)) cur.body += l + "\n";
    });
  };
  for (const f of gitlab) split(f, texts.get(f)!, "");
  const key = (b: Block, k: string) => b.body.match(new RegExp(`^  ${k}:[ \\t]*["']?([^"'\\s#]+)`, "m"))?.[1];
  const byName = new Map(blocks.map((b) => [b.name, b]));
  for (const b of blocks) {
    if (b.name.startsWith(".") || !/^  (script|extends|trigger):/m.test(b.body)) continue;
    const base = byName.get(key(b, "extends") ?? "");
    const layer = layerOf(b.name, key(b, "stage") ?? (base && key(base, "stage")) ?? "");
    if (!layer) continue;
    const rules = b.body.match(/^  rules:\n((?:    .*\n|\s*\n)*)/m)?.[1] ?? "";
    const off = rules.match(/if:\s*'?"?\$(\w+)\s*!=\s*"true"[^\n]*\n\s*when:\s*never/)?.[1];
    // A job that only runs while a switch is off stands in for the real one.
    if (!off && /^\s*- if:\s*'?"?\$\w+\s*!=\s*"true"/m.test(rules)) continue;
    // It runs by itself on a merge request or branch, unless every such rule says manual.
    const auto = !rules || rules.split(/^\s{4}- /m).some((r) => r.trim() && !/when:\s*(manual|never)/.test(r) && !/"schedule"/.test(r));
    const note = off ? `off unless ${off}` : !auto ? (/"schedule"/.test(rules) ? "scheduled or by hand" : "by hand") : "";
    out.push({ name: b.name, layer, file: b.file, line: b.line, note: note || (/^  allow_failure:\s*true/m.test(b.body) ? "may fail" : "") });
  }
  for (const f of files.filter((x) => /^\.github\/workflows\/[^/]+\.ya?ml$/.test(x))) {
    const t = read(join(root, f)), at = t ? t.text.split("\n").findIndex((l) => /^jobs:/.test(l)) : -1;
    if (!t || at < 0) continue;
    blocks.length = 0;
    split(f, t.text, "  ", at + 1);
    for (const b of blocks) {
      const layer = layerOf(b.name, "");
      if (layer) out.push({ name: b.name, layer, file: f, line: b.line, note: /^    continue-on-error:\s*true/m.test(b.body) ? "may fail" : "" });
    }
  }
  return out;
}
