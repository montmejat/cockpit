// What the agent found in the review (src/findings.ts): the one picked, going from one to the next
// (j k in the git panel's list, ]f [f in the editor), and what you do with one.

import { api } from "./code";
import { projects, split, type Project } from "./projects.svelte";
import { draftInChat, looking, openFile, sendToChat } from "./state.svelte";
import type { Finding } from "./types";

export const picked = $state({ id: null as string | null });
export const findingsOf = (p: Project) => p.L.review?.findings?.list ?? [];

export function showFinding(p: Project, f: Finding) { picked.id = f.id; openFile(p.prefix + f.path, f.line); }
// The next or previous one, around the ends: in the open file's project, else the first that has any.
export function stepFinding(dir: 1 | -1) {
  const own = split(looking.path).p, p = findingsOf(own).length ? own : projects.find((x) => findingsOf(x).length);
  if (!p) return;
  const list = findingsOf(p), i = list.findIndex((f) => f.id === picked.id);
  showFinding(p, list[i < 0 ? (dir > 0 ? 0 : list.length - 1) : (i + dir + list.length) % list.length]);
}
export const dismissFinding = (p: Project, id: string) => api.post(p.base + "api/review/findings/dismiss", { id });
export const undoDismiss = (p: Project) => api.post(p.base + "api/review/findings/dismiss", { back: true });
// Dismiss the picked one from the editor; the next one shows.
export function dismissPicked() {
  for (const p of projects) {
    const list = findingsOf(p), i = list.findIndex((f) => f.id === picked.id);
    if (i < 0) continue;
    const next = list[i + 1] ?? list[i - 1];
    void dismissFinding(p, list[i].id);
    if (next) showFinding(p, next); else picked.id = null;
    return;
  }
}
const said = (p: Project, f: Finding) => `${p.prefix ? p.path + "/" : ""}${f.path}:${f.line}: ${f.claim} ${f.when}`;
export const fixFinding = (p: Project, f: Finding) => sendToChat(`Fix this, found in the review. Check it is real first, and change only what it needs.\n\n${said(p, f)}`);
export const askFinding = (p: Project, f: Finding) => draftInChat(`About ${said(p, f)}\n`);
