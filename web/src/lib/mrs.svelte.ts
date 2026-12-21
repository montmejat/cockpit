// The open merge requests of a project (src/mrs.ts, GET api/mrs), shared by the git panel's list
// and the Merge requests tab, and your order for them (kept per project in the page's storage).
// Asked for when first shown, then every two minutes while one of them is on screen.
// The tab's grouping too, for the whole workspace: by project, or by the topics an agent made
// (POST api/mrs/topics, src/mrtopics.ts), kept with when they were made until you regroup.
import { api } from "./code";
import { S, store } from "./state.svelte";
import { topicsOf, type Topics } from "./mrgroups";
import type { Tracker } from "./types";

export interface Mrs { t: Tracker | null; loading: boolean; order: string[] }
const all = new Map<string, Mrs>();
const key = (project: string) => "cockpit-mr-order-" + project;

export function mrsOf(base: string, project: string): Mrs {
  let x = all.get(base);
  if (!x) {
    let order: string[] = [];
    try { order = JSON.parse(store.get(key(project), "[]")); } catch {}
    const made: Mrs = $state({ t: null, loading: false, order });
    all.set(base, (x = made));
  }
  return x;
}

export async function loadMrs(base: string, project: string, fresh = false) {
  const x = mrsOf(base, project);
  if (x.loading) return;
  x.loading = true;
  // The server gives up on the forge after 30 s; a request that never comes back (it once waited
  // for a free connection for good) mustn't leave the list spinning and skipping its refreshes.
  const late = new Promise<never>((_, fail) => setTimeout(() => fail(new Error("no answer from cockpit's server")), 60_000));
  try { x.t = await Promise.race([api.get<Tracker>(base + "api/mrs" + (fresh ? "?fresh=1" : "")), late]); }
  catch (e) { x.t = { forge: null, me: null, list: x.t?.list ?? [], error: String(e), at: Date.now() }; }
  finally { x.loading = false; }
}

export function setOrder(base: string, project: string, order: string[]) {
  const x = mrsOf(base, project);
  x.order = order;
  store.set(key(project), JSON.stringify(order));
}

// ---- the tab's grouping ------------------------------------------------------------------------
const TOPICS = "cockpit-mr-topics-" + (S.workspace?.name ?? S.project), GROUP = "cockpit-mr-group", FOLDED = "cockpit-mr-folded";
const folded0 = (() => { try { const v = JSON.parse(store.get(FOLDED, "[]")); return Array.isArray(v) ? v.filter((x) => typeof x === "string") : []; } catch { return []; } })();
export const grouping = $state({
  by: (store.get(GROUP, "project") === "topic" ? "topic" : "project") as "project" | "topic",
  topics: topicsOf(store.get(TOPICS, "")),
  busy: false, error: "",
  folded: folded0 as string[], // the sections folded: "p:<project>" or "t:<topic>"
});
export function groupBy(by: "project" | "topic") { grouping.by = by; store.set(GROUP, by); }
export function fold(id: string, folded: boolean) {
  grouping.folded = folded ? [...grouping.folded.filter((x) => x !== id), id] : grouping.folded.filter((x) => x !== id);
  store.set(FOLDED, JSON.stringify(grouping.folded));
}
// One agent call: the MRs (as mrgroups.ts forTopics gives them) grouped by topic. Asked of the
// page's own server; it gets the other projects' MRs from the page.
export async function regroup(mrs: unknown[]) {
  if (grouping.busy) return;
  grouping.busy = true; grouping.error = "";
  try {
    const r = await api.post<{ topics?: Topics["topics"]; error?: string }>("api/mrs/topics", { mrs });
    if (r.error || !r.topics) throw new Error(r.error ?? "no answer");
    grouping.topics = { at: Date.now(), topics: r.topics };
    store.set(TOPICS, JSON.stringify(grouping.topics));
  } catch (e) { grouping.error = "grouping by topic failed: " + String((e as Error)?.message ?? e); }
  finally { grouping.busy = false; }
}
