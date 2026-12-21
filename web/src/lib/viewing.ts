// What you have open in cockpit, said to the agent with your message, so "this", "here" or "that
// function" need no path: the file (the lines on screen, the selection), the diff, the commit, or
// the diagram (and the box picked on it), and the merge request under review in any project of
// the window. The chat shows it as a chip over the message box and sends it when it changed since
// the last message (Chat.svelte).

import { byId, cur, looking, mp, ui } from "./state.svelte";
import { here, many, projectNamed, projects, split } from "./projects.svelte";

export type Viewing = { key: string; label: string; text: string };

const INTRO = "What the user has open in cockpit as they write this message. It is context, not a request: it says what words like \"this\", \"here\" or \"that function\" refer to.\n";
const base = (p: string) => p.split("/").pop() ?? p;
// A page path ("@name/path" for another project's file) as the agent can open it.
function fileOf(pagePath: string) {
  const at = split(pagePath);
  return { file: at.p.path ? at.p.path.replace(/\/$/, "") + "/" + at.path : at.path, project: at.p.name, rel: at.path };
}

// The review open in the window's projects (a merge request, or a branch picked by hand): what
// "this MR" or "the review" means.
function reviewing(): Viewing[] {
  return projects.flatMap((p) => {
    const r = p.L.review;
    if (!r) return [];
    const root = p.path.replace(/\/$/, "");
    const what = r.mr ? `merge request ${r.mr.ref} "${r.mr.title}" by ${r.mr.author} (${r.mr.url})` : `the branch ${r.branch}, picked by hand (no merge request)`;
    const text = `The owner is reviewing ${what} in project ${p.name} (${root}): ${r.branch} against ${r.target}, ${r.files.length} file${r.files.length === 1 ? "" : "s"} changed` +
      (r.base ? `; its diff: git -C ${root} diff ${r.base}` : "") + "." +
      (r.mr ? ` Its discussions: the mcp__cockpit__review_threads tool with project "${p.name}".` : "");
    return [{ key: `r:${p.name}:${r.mr?.ref ?? r.branch}`, label: r.mr ? `MR ${r.mr.ref}` : `review ${r.branch}`, text }];
  });
}

export function viewing(): Viewing | null {
  const tab = viewingTab(), revs = reviewing();
  if (!revs.length) return tab;
  const key = [tab?.key ?? "", ...revs.map((r) => r.key)].join("|");
  const label = [tab?.label, ...revs.map((r) => r.label)].filter(Boolean).join(" · ");
  return { key, label, text: (tab?.text ?? INTRO.trimEnd()) + "\n" + revs.map((r) => r.text).join("\n") };
}

function viewingTab(): Viewing | null {
  const t = cur();
  if (!t || ui.home) return null; // Home sits over the tabs: none of them is on screen
  if (t.kind === "file") {
    const f = fileOf(t.path), mine = looking.path === t.path;
    const sel = mine ? looking.sel : null, lo = mine ? looking.lo : 0, hi = mine ? looking.hi : 0;
    const span = (a: number, b: number) => (a === b ? `${a}` : `${a}-${b}`);
    const label = sel ? `selection in ${base(f.rel)}:${span(sel.from, sel.to)}` : `${base(f.rel)}${hi ? ":" + span(lo, hi) : ""}`;
    let text = `${INTRO}The file ${f.file} (project ${f.project})${hi ? `, lines ${lo}-${hi} on screen` : ""}`;
    text += sel ? `, with ${sel.from === sel.to ? `line ${sel.from}` : `lines ${sel.from}-${sel.to}`} selected:\n\`\`\`\n${sel.text}\n\`\`\`` : ".";
    return { key: "f:" + label, label, text };
  }
  if (t.kind === "diff") {
    const f = fileOf(t.path);
    return { key: `d:${t.staged}:${t.path}`, label: `changes of ${base(f.rel)}`, text: `${INTRO}The ${t.staged ? "staged" : "unstaged"} changes of ${f.file} (project ${f.project}).` };
  }
  if (t.kind === "copy") return { key: "copy:" + t.id + t.path, label: "copy of " + t.path.split("/").pop(), text: `${INTRO}The diff of ${t.path} as an agent changed it in its own copy of the project (not in the owner's files).` };
  if (t.kind === "commit") {
    const p = projectNamed(t.project);
    return { key: `c:${p.name}:${t.sha}`, label: `commit ${t.sha.slice(0, 8)}`, text: `${INTRO}Commit ${t.sha} of project ${p.name} (${p.path}).` };
  }
  if (t.kind === "guardrails") return { key: "g", label: "guardrails", text: `${INTRO}cockpit's guardrails page (.cockpit/guardrails.json).` };
  if (t.kind === "mrs") {
    const where = many ? `of every project of the workspace (${projects.map((p) => `${p.name}: ${p.path}`).join(", ")})` : `of project ${here.name} (${here.path})`;
    return { key: "mrs", label: "merge requests", text: `${INTRO}The open merge requests ${where}: stacks, where each stands, the order its owner set (glab or gh can tell you more).` };
  }
  // the map: the diagram shown, and the box picked or zoomed into
  const d = byId(t.id);
  if (!d) return null;
  const p = mp(), root = projectNamed(t.project).path.replace(/\/$/, "");
  const boxId = t.code ?? ui.picked, n = boxId ? d.nodes.find((x) => x.id === boxId) : undefined;
  let text = `${INTRO}The diagram "${d.id}" of project ${p.name} (${root}/.cockpit/diagrams/${d.id}.json): ${d.tldr || d.question}`;
  if (n) text += `\nThe box "${n.label}" (id ${n.id}) is ${t.code ? "zoomed into, its code shown" : "picked"}: ${n.tldr || n.explain}${n.anchors?.length ? `\nIts code: ${n.anchors.join(", ")}` : ""}`;
  const label = `diagram ${d.id}${n ? " › " + n.label : ""}`;
  return { key: `m:${p.name}:${label}`, label, text };
}
