// The Merge requests tab's sections (MrList.svelte), kept apart to be tested. In a workspace the tab
// shows every project's open MRs; an MR is known by its project and its ref ("limb-stack!42"),
// since two projects both have a !42. The sections are the projects, or the topics an agent made
// (src/mrtopics.ts, kept by the page with when it was made): an MR opened since, in no topic, goes
// to "Other" until the next grouping, and a topic whose MRs have all closed goes away.

import type { TrackedMr } from "./types";

export const mrKey = (project: string, m: { ref: string }) => project + m.ref;

export interface Topic { name: string; refs: string[] }
export interface Topics { at: number; topics: Topic[] }
export const OTHER = "Other";

// `items` in sections by topic: each section's in the order they came (projects, then your order);
// "Other" last.
export function byTopic<T>(topics: Topic[], items: T[], key: (x: T) => string): { name: string; items: T[] }[] {
  const where = new Map<string, number>();
  topics.forEach((t, i) => t.refs.forEach((r) => { if (!where.has(r)) where.set(r, i); }));
  let other = topics.findIndex((t) => t.name === OTHER);
  const names = topics.map((t) => t.name);
  if (other < 0) other = names.push(OTHER) - 1;
  const out = names.map((name) => ({ name, items: [] as T[] }));
  for (const x of items) out[where.get(key(x)) ?? other].items.push(x);
  return [...out.filter((_, i) => i !== other), out[other]].filter((s) => s.items.length);
}

// What the agent is told about each MR (src/mrtopics.ts, TopicMr).
export const forTopics = (project: string, m: TrackedMr) =>
  ({ key: mrKey(project, m), project, title: m.title, source: m.source, target: m.target, labels: m.labels, draft: m.draft });

// A saved grouping, if it is one (it comes from the page's storage).
export function topicsOf(json: string): Topics | null {
  try {
    const v = JSON.parse(json);
    if (!v || typeof v.at !== "number" || !Array.isArray(v.topics)) return null;
    const topics = v.topics.filter((t: any) => typeof t?.name === "string" && Array.isArray(t.refs))
      .map((t: any) => ({ name: t.name, refs: t.refs.filter((r: unknown) => typeof r === "string") }));
    return { at: v.at, topics };
  } catch { return null; }
}
