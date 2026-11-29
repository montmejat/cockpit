// What a shell command the agent ran changed in a project: sed, a heredoc, a script, a formatter.
// The edit tools say which file they edit; a shell command doesn't, so the working copy is looked
// at before and after it (chat-turn.ts). Two looks: what git says isn't committed, and, when the
// command moved HEAD (it committed, or switched branch), what differs between the two commits.
// A file counts when it was written since the first look, so committing or staging isn't an edit.
// Ignored files don't count. Someone else's write during the command can't be told apart.

import { lstat } from "node:fs/promises";
import { join } from "node:path";
import type { Git } from "./git.ts";

export type Look = { at: number; head: string; files: Map<string, string> };

// A file's identity on disk: any write changes it (ctime, so a move or a kept mtime shows too).
async function stamp(root: string, path: string) {
  try { const s = await lstat(join(root, path)); return { key: `${s.ino}:${s.size}:${s.mtimeMs}:${s.ctimeMs}`, ctime: s.ctimeMs }; }
  catch { return { key: "gone", ctime: 0 }; }
}

export async function look(root: string, git: Pick<Git, "status" | "tip">): Promise<Look> {
  const at = Date.now();
  const [st, head] = await Promise.all([git.status(), git.tip()]);
  return { at, head, files: new Map(await Promise.all(st.map(async (s) => [s.path, (await stamp(root, s.path)).key] as const))) };
}

// The files changed since a look, relative to the project.
export async function changedSince(root: string, git: Pick<Git, "status" | "tip" | "filesBetween">, before: Look): Promise<string[]> {
  const [st, head] = await Promise.all([git.status(), git.tip()]);
  const between = head !== before.head && head && before.head ? await git.filesBetween(before.head, head) : [];
  const paths = new Set([...before.files.keys(), ...st.map((s) => s.path), ...between]);
  const changed = await Promise.all([...paths].map(async (p) => {
    const was = before.files.get(p), now = await stamp(root, p);
    // Not listed before: it was as committed, so it changed if it's gone or written since (the
    // kernel's file clock runs a few milliseconds behind Date.now()).
    return was !== undefined ? was !== now.key : now.key === "gone" || now.ctime >= before.at - 20;
  }));
  return [...paths].filter((_, i) => changed[i]).sort();
}
