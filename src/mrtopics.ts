// The open merge requests grouped by topic (feature or area), for the Merge requests tab's
// "By topic" (web: MrList.svelte): one call to Claude with each MR's project, title, branches and
// labels, which names a few topics and puts each MR in exactly one. Asked for on a click, never on
// its own; the page keeps the answer. What comes back is checked against what was sent: an MR it
// forgot goes to "Other", one it made up or gave twice is dropped, an empty topic too.

import { callClaudeAsync } from "./claude.ts";

// An MR as the page sends it: `key` is "<project><ref>" ("limb-stack!42"), unique in the workspace.
export interface TopicMr { key: string; project: string; title: string; source: string; target: string; labels: string[]; draft: boolean }
export interface Topic { name: string; refs: string[] }
export const OTHER = "Other";

export function topicsPrompt(mrs: TopicMr[]): string {
  const lines = mrs.map((m) => `- ${m.key} [${m.project}] ${m.title}  (${m.source} → ${m.target})${m.labels.length ? "  labels: " + m.labels.join(", ") : ""}${m.draft ? "  draft" : ""}`);
  return `## The open merge requests (${mrs.length})\n${lines.join("\n")}`;
}

// The model's answer, made sound: every key sent in exactly one topic, in the order the topics came;
// keys it didn't place go to "Other", which comes last.
export function topicsFrom(answer: { topics?: { name?: unknown; refs?: unknown }[] } | null | undefined, keys: string[]): Topic[] {
  const known = new Set(keys), placed = new Set<string>(), out: Topic[] = [];
  for (const t of answer?.topics ?? []) {
    const name = typeof t?.name === "string" && t.name.trim() ? t.name.trim().slice(0, 60) : OTHER;
    const refs = (Array.isArray(t?.refs) ? t.refs : []).filter((r): r is string => typeof r === "string" && known.has(r) && !placed.has(r));
    refs.forEach((r) => placed.add(r));
    const same = out.find((x) => x.name.toLowerCase() === name.toLowerCase());
    if (same) same.refs.push(...refs); else out.push({ name, refs });
  }
  const left = keys.filter((k) => !placed.has(k));
  let other = out.find((x) => x.name.toLowerCase() === OTHER.toLowerCase());
  if (!other) out.push((other = { name: OTHER, refs: [] }));
  other.refs.push(...left);
  // "Other" last, empty topics gone
  return [...out.filter((x) => x !== other), other].filter((x) => x.refs.length);
}

const SYSTEM = [
  "You group a team's open merge requests by topic: the feature, area or piece of work each one is about, so the owner can see what is going on at a glance.",
  "Read the titles, branch names and labels. MRs of different projects can share a topic when they are the same piece of work (the same feature across a library and its app).",
  "Make few topics: between 3 and 8 for a long list, fewer for a short one. A topic of one MR is fine only when nothing else is close. Each MR goes in exactly one topic.",
  `Topic names are 1 to 4 words, specific to this work ("Gripper calibration", "CI pipeline"), not generic ("Improvements", "Misc"). Put what fits nowhere in "${OTHER}".`,
  "Answer with the MRs' keys exactly as given (the part before the project in brackets).",
].join("\n");
const SCHEMA = {
  type: "object", additionalProperties: false, required: ["topics"],
  properties: {
    topics: { type: "array", items: { type: "object", additionalProperties: false, required: ["name", "refs"], properties: { name: { type: "string" }, refs: { type: "array", items: { type: "string" } } } } },
  },
};

export async function groupMrs(mrs: TopicMr[]): Promise<{ topics: Topic[]; costUsd: number; ms: number }> {
  if (!mrs.length) return { topics: [], costUsd: 0, ms: 0 };
  const t0 = Date.now();
  const r = await callClaudeAsync<{ topics: { name: string; refs: string[] }[] }>({ system: SYSTEM, prompt: topicsPrompt(mrs), schema: SCHEMA, model: "sonnet" });
  return { topics: topicsFrom(r.output, mrs.map((m) => m.key)), costUsd: r.costUsd, ms: Date.now() - t0 };
}

// The request's body, checked: a list of MRs, each with a key and a title at least.
export function topicMrsOf(body: any): TopicMr[] {
  const list = Array.isArray(body?.mrs) ? body.mrs : null;
  if (!list) throw new Error("expected { mrs: [...] }");
  const str = (v: unknown, n = 300) => (typeof v === "string" ? v.slice(0, n) : "");
  return list.slice(0, 400).filter((m: any) => typeof m?.key === "string" && m.key).map((m: any): TopicMr => ({
    key: str(m.key, 200), project: str(m.project, 100), title: str(m.title), source: str(m.source, 200), target: str(m.target, 200),
    labels: Array.isArray(m.labels) ? m.labels.filter((l: unknown) => typeof l === "string").slice(0, 20).map((l: string) => l.slice(0, 60)) : [], draft: !!m.draft,
  }));
}
