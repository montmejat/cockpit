// An agent's own copy of the project, for when another agent is already working in the owner's
// files (chat.ts decides when). It is a git worktree in cockpit's state folder, filled with the
// project as it is, uncommitted work included:
//   copies/<project>-<hash>/<n>/copy.json      what it is (Copy, below)
//   copies/<project>-<hash>/<n>/<project>/     the files, while it is live
//
// Its work is what differs between two commits in cockpit's snapshot store (snapshot.ts): `base`,
// the project when the copy was made, and `tip`, the copy as last looked at. Bringing it in is a
// three-way merge of that into the owner's files, which are written only if nothing clashes. Since
// the two commits hold all the work, the folder can go at any time (park) and be made again (revive).
//
// A copy exists only while it holds work the owner hasn't decided on: without changes, brought in
// or thrown away, it is deleted. Nothing but the worktree's own entry lands in the project's .git.

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { copyFile, cp, lstat, mkdir, readFile, rename, rm, rmdir, symlink } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { isTrusted, loadGuardrails, trust, untrust } from "./guardrails.ts";
import { snapStore } from "./snapshot.ts";
import { outDir, STATE } from "./turns.ts";

export type CopyFile = { path: string; st: string; added: number; removed: number }; // st: A, M, D, T
export type Copy = {
  cockpitCopy: true; id: string; root: string; dir: string;
  session: string | null; // the conversation it is of (null until Claude Code names it)
  status: "open" | "discarded"; // discarded: until the conversation goes on, it can be undone
  live: boolean; pid: number; // its folder exists, for the server with this pid
  at: string;
  base: string; tip: string; files: CopyFile[];
  skip: string[]; // links to the owner's folders, never part of its work
  marked: string[]; // files left with conflict markers for the agent to sort out (merge)
};

type Opts = { cwd: string; env?: Record<string, string>; input?: string; ok?: number[]; timeout?: number };
function run(cmd: string, args: string[], o: Opts): Promise<{ out: string; code: number }> {
  return new Promise((done, fail) => {
    const c = execFile(cmd, args, { cwd: o.cwd, encoding: "utf8", maxBuffer: 256 << 20, timeout: o.timeout, env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", ...o.env } }, (e, out, err) => {
      const code = e ? (typeof (e as any).code === "number" ? (e as any).code : -1) : 0;
      if (code && !o.ok?.includes(code)) fail(new Error(String(err || e?.message).trim().split("\n").slice(-4).join("\n")));
      else done({ out: String(out), code });
    });
    c.stdin?.on("error", () => {});
    c.stdin?.end(o.input);
  });
}
const git = async (args: string[], o: Opts) => (await run("git", args, o)).out;
const nul = (s: string) => s.split("\0").filter(Boolean);
const exists = (p: string) => lstat(p).then(() => true, () => false);
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (e: any) { return e.code === "EPERM"; } };
const ME = { GIT_AUTHOR_NAME: "cockpit", GIT_AUTHOR_EMAIL: "cockpit@localhost", GIT_COMMITTER_NAME: "cockpit", GIT_COMMITTER_EMAIL: "cockpit@localhost" };

// Where a copy's guardrails results go: apart from the owner's own.
export const checksName = (project: string, id: string) => join(project, "copies", id);

export function createCopies(root: string, project: string) {
  root = existsSync(root) ? realpathSync(root) : root;
  const home = join(STATE, "copies", `${basename(root)}-${createHash("sha1").update(root).digest("hex").slice(0, 8)}`);
  const at = (c: Copy, ...p: string[]) => join(home, c.id, ...p);
  const all = new Map<string, Copy>();
  if (existsSync(home)) for (const id of readdirSync(home)) {
    try { const c = JSON.parse(readFileSync(join(home, id, "copy.json"), "utf8")); if (c.cockpitCopy && c.root === root) all.set(id, c); } catch {}
  }
  function save(c: Copy) {
    mkdirSync(at(c), { recursive: true, mode: 0o700 });
    writeFileSync(at(c, "copy.json.new"), JSON.stringify(c, null, 1));
    renameSync(at(c, "copy.json.new"), at(c, "copy.json"));
  }
  // Another cockpit window has it.
  const elsewhere = (c: Copy) => c.live && c.pid !== process.pid && alive(c.pid);

  // One operation at a time on a copy, and one merge at a time into the owner's files.
  const queues = new Map<string, Promise<unknown>>();
  function queued<T>(key: string, f: () => Promise<T>): Promise<T> {
    const p = (queues.get(key) ?? Promise.resolve()).catch(() => {}).then(f);
    queues.set(key, p);
    return p;
  }

  // ---- in the store: the files of a folder as a commit ---------------------------------------

  const inStore = (tree: string, index: string) => ({ GIT_DIR: snapStore(root), GIT_WORK_TREE: tree, GIT_INDEX_FILE: index });
  // `index` is kept between calls, so only files written since are read again.
  async function commitOf(c: Copy, tree: string, index: string, name: string) {
    const env = inStore(tree, at(c, index));
    await git(["add", "-A"], { cwd: tree, env });
    // Not as excluded paths of the add: git refuses those it ignores.
    if (tree === c.dir && c.skip.length) await git(["rm", "-r", "-q", "--cached", "--ignore-unmatch", "--", ...c.skip.map((p) => `:(literal)${p}`)], { cwd: tree, env });
    const t = (await git(["write-tree"], { cwd: tree, env })).trim();
    const ref = `refs/cockpit/copy/${c.id}/${name}`;
    const last = (await run("git", ["rev-parse", "-q", "--verify", ref], { cwd: root, env, ok: [1] })).out.trim();
    if (last && (await git(["rev-parse", `${last}^{tree}`], { cwd: root, env })).trim() === t) return last;
    const commit = (await git(["commit-tree", t, "-m", `cockpit copy ${c.id}: ${name}`], { cwd: tree, env: { ...env, ...ME } })).trim();
    await git(["update-ref", ref, commit], { cwd: root, env });
    return commit;
  }
  const store = (args: string[], o: Partial<Opts> = {}) => git(args, { cwd: root, env: { GIT_DIR: snapStore(root) }, ...o });
  async function changes(a: string, b: string): Promise<CopyFile[]> {
    const [st, num] = await Promise.all([
      store(["diff", "--name-status", "--no-renames", "-z", a, b]),
      store(["diff", "--numstat", "--no-renames", "-z", a, b]),
    ]);
    const n = new Map(nul(num).map((l) => { const [add, del, ...p] = l.split("\t"); return [p.join("\t"), [+add || 0, +del || 0]] as const; }));
    const x = nul(st), out: CopyFile[] = [];
    for (let i = 0; i + 1 < x.length; i += 2) { const [added, removed] = n.get(x[i + 1]) ?? [0, 0]; out.push({ st: x[i][0], path: x[i + 1], added, removed }); }
    return out;
  }
  // Some files of a folder as they are in a commit or tree: written one by one beside their place
  // and moved there, so none is ever half there.
  async function write(c: Copy, into: string, tree: string, files: { st: string; path: string }[]) {
    const tmp = at(c, "out"), env = inStore(into, at(c, "out.index"));
    await rm(tmp, { recursive: true, force: true });
    const put = files.filter((f) => f.st !== "D").map((f) => f.path);
    await git(["read-tree", tree], { cwd: into, env });
    await git(["checkout-index", "-z", "--stdin", `--prefix=${tmp}/`], { cwd: into, env, input: put.map((p) => p + "\0").join("") });
    for (const f of files) if (f.st === "D") {
      await rm(join(into, f.path), { force: true });
      // git keeps no empty folder
      for (let d = dirname(f.path); d !== "."; d = dirname(d)) { try { await rmdir(join(into, d)); } catch { break; } }
    }
    for (const p of put) {
      const to = join(into, p), beside = to + ".cockpit-new";
      await mkdir(dirname(to), { recursive: true });
      await cp(join(tmp, p), beside, { verbatimSymlinks: true, force: true });
      await rename(beside, to);
    }
    await rm(tmp, { recursive: true, force: true });
  }

  // ---- the folder ----------------------------------------------------------------------------

  // Why this project can't be copied, or null.
  async function cannot(): Promise<string | null> {
    const top = (await run("git", ["rev-parse", "--show-toplevel"], { cwd: root, ok: [128] })).out.trim();
    if (!top) return "it isn't a git repository";
    if (top !== root) return "it is a folder inside a bigger repository";
    if ((await run("git", ["rev-parse", "-q", "--verify", "HEAD"], { cwd: root, ok: [1, 128] })).code) return "it has no commit yet";
    if (existsSync(join(root, ".gitmodules"))) return "it has submodules";
    if (await readFile(join(root, ".gitattributes"), "utf8").then((t) => /filter=/.test(t), () => false)) return "git filters its files (LFS or the like)";
    return null;
  }

  // What git ignores (dependencies, build output, local settings), so the copy builds and runs:
  // cloned, which costs no space and little time where the disk can (btrfs, xfs). Elsewhere only
  // small files are copied, and dependencies are links to the owner's.
  async function ignored(c: Copy) {
    const list = nul(await git(["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory"], { cwd: root }));
    const until = Date.now() + 60_000;
    for (const e of list) {
      const p = e.replace(/\/$/, ""), from = join(root, p), to = join(c.dir, p);
      if (/(^|\/)worktrees$/.test(p) || await exists(to)) continue;
      await mkdir(dirname(to), { recursive: true });
      const left = until - Date.now();
      try {
        if (left <= 0) throw new Error("too long");
        await run("cp", ["-a", "--reflink=always", "--", from, to], { cwd: root, timeout: left });
      } catch {
        await rm(to, { recursive: true, force: true });
        const s = await lstat(from).catch(() => null);
        if (s?.isFile() && s.size < 1 << 20) await copyFile(from, to).catch(() => {});
        else if (basename(p) === "node_modules") { await symlink(from, to).then(() => c.skip.push(p), () => {}); }
      }
    }
  }
  // The folder, holding a commit's files.
  async function fill(c: Copy, commit: string) {
    await drop(c);
    c.skip = [];
    c.live = true; c.pid = process.pid;
    save(c); // before the folder: one left behind is always known
    try {
      await git(["-c", "core.hooksPath=/dev/null", "worktree", "add", "--detach", "--no-checkout", c.dir, "HEAD"], { cwd: root });
      const env = inStore(c.dir, at(c, "tree.index"));
      await git(["read-tree", commit], { cwd: c.dir, env });
      await git(["checkout-index", "-a", "-f", "-u"], { cwd: c.dir, env });
      await git(["reset", "-q"], { cwd: c.dir, ok: [1] }); // its own index, so `git status` there says what isn't committed
      await ignored(c);
      const { g } = loadGuardrails(root);
      if (g && isTrusted(root, g)) trust(c.dir, g); // the owner trusted these same commands
      save(c);
    } catch (e) { await drop(c); save(c); throw e; }
  }
  async function drop(c: Copy) {
    if (!c.dir.startsWith(home + "/")) throw new Error("not a copy's folder: " + c.dir);
    untrust(c.dir);
    const gone = () => run("git", ["worktree", "remove", "--force", "--force", c.dir], { cwd: root, ok: [128, 255] }).catch(() => {});
    await gone(); // its entry, also when the folder is gone already
    if (existsSync(c.dir)) { await rm(c.dir, { recursive: true, force: true }); await gone(); }
    await rm(at(c, "tree.index"), { force: true });
    c.live = false;
  }
  // Its work so far, from its folder.
  async function look(c: Copy) {
    if (c.live && !existsSync(c.dir)) { await drop(c); save(c); } // deleted by someone: what was last seen of it stays
    if (!c.live) return c.files;
    const tip = await commitOf(c, c.dir, "tree.index", "tip");
    if (tip !== c.tip) { c.tip = tip; c.files = await changes(c.base, tip); save(c); }
    return c.files;
  }
  async function forget(c: Copy) {
    await drop(c);
    all.delete(c.id);
    await rm(join(home, c.id), { recursive: true, force: true });
    await rm(outDir(checksName(project, c.id)), { recursive: true, force: true });
  }
  // The owner's files and the copy's, merged: the tree, and what clashes.
  async function merged(c: Copy) {
    await look(c);
    const mine = await commitOf(c, root, "root.index", "mine");
    const { out, code } = await run("git", ["merge-tree", "--write-tree", "-z", "--name-only", "--no-messages", `--merge-base=${c.base}`, mine, c.tip],
      { cwd: root, env: { GIT_DIR: snapStore(root) }, ok: [1] });
    const [tree, ...clash] = nul(out);
    return { mine, tree, clash: code ? [...new Set(clash)] : [] };
  }

  return {
    list: () => [...all.values()],
    of: (session: string | null) => (session ? [...all.values()].find((c) => c.session === session && !elsewhere(c)) ?? null : null),
    async create(session: string | null): Promise<Copy> {
      const no = await cannot();
      if (no) throw new Error(no);
      // The first number free: Claude Code keeps a folder per path it ran in, so paths are used again.
      mkdirSync(home, { recursive: true, mode: 0o700 });
      let n = 1;
      for (;; n++) try { mkdirSync(join(home, String(n)), { mode: 0o700 }); break; } catch (e: any) { if (e.code !== "EEXIST") throw e; }
      const id = String(n);
      const c: Copy = { cockpitCopy: true, id, root, dir: join(home, id, basename(root)), session, status: "open", live: false, pid: process.pid, at: new Date().toISOString(), base: "", tip: "", files: [], skip: [], marked: [] };
      return queued(id, async () => {
        save(c); all.set(id, c);
        try {
          c.base = c.tip = await commitOf(c, root, "root.index", "base");
          await fill(c, c.base);
          // the owner's check results are what the agent starts from
          const from = join(outDir(project), "guardrails.json"), to = outDir(checksName(project, id));
          if (existsSync(from)) { await mkdir(to, { recursive: true }); await copyFile(from, join(to, "guardrails.json")); }
        } catch (e) { await forget(c); throw e; }
        return c;
      });
    },
    setSession(c: Copy, session: string) { c.session = session; if (all.has(c.id)) save(c); },
    look: (c: Copy) => queued(c.id, () => look(c)),
    // Its folder again, if it was put away.
    revive: (c: Copy) => queued(c.id, async () => { if (!c.live || !existsSync(c.dir)) await fill(c, c.tip); }),
    // Its folder goes; its work is kept, if there is any. Returns whether there is.
    park: (c: Copy) => queued(c.id, async () => {
      if (!all.has(c.id)) return false;
      if (!(await look(c)).length) { await forget(c); return false; }
      await drop(c);
      save(c);
      return true;
    }),
    // Into the owner's files, all of it or (when something clashes) none of it. The copy stays until
    // it is removed.
    bring: (c: Copy) => queued(c.id, () => queued("owner", async (): Promise<{ files: CopyFile[]; clash: string[]; unresolved?: boolean }> => {
      await look(c);
      const left: string[] = [];
      for (const p of c.marked) {
        const text = await store(["cat-file", "blob", `${c.tip}:${p}`]).catch(() => "");
        if (/^(<{7}|>{7}) /m.test(text)) left.push(p);
      }
      if (left.length) return { files: [], clash: left, unresolved: true };
      const { mine, tree, clash } = await merged(c);
      if (clash.length) return { files: [], clash };
      const files = await changes(mine, tree);
      if (!files.length) return { files, clash };
      // Anyone writing these files since they were read is not written over.
      const now = await commitOf(c, root, "root.index", "mine");
      if (now !== mine) {
        const moved = new Set((await changes(mine, now)).map((f) => f.path));
        if (files.some((f) => moved.has(f.path))) throw new Error("your files changed just now: try again");
      }
      try { await write(c, root, tree, files); }
      catch (e) {
        // as they were, so it is none of it
        await write(c, root, mine, files.map((f) => ({ path: f.path, st: f.st === "A" ? "D" : "M" }))).catch(() => {});
        throw e;
      }
      return { files, clash };
    })),
    // The owner's changes merged into the copy, with conflict markers where they clash, for its agent
    // to sort out: its work is then on top of the owner's files as they are now.
    merge: (c: Copy) => queued(c.id, async () => {
      if (!c.live) await fill(c, c.tip);
      const { mine, tree, clash } = await merged(c);
      await write(c, c.dir, tree, await changes(c.tip, tree));
      c.base = mine; c.marked = clash;
      await git(["update-ref", `refs/cockpit/copy/${c.id}/base`, mine], { cwd: root, env: { GIT_DIR: snapStore(root) } });
      c.tip = ""; // looked at again against the new base
      save(c);
      await look(c);
      return clash;
    }),
    discard: (c: Copy) => queued(c.id, async () => { await look(c); await drop(c); c.status = "discarded"; save(c); }),
    undo: (c: Copy) => queued(c.id, async () => { c.status = "open"; save(c); }),
    remove: (c: Copy) => queued(c.id, () => forget(c)),
    diff: (c: Copy, path: string) => store(["diff", "--no-color", "--no-ext-diff", "--no-renames", c.base, c.tip, "--", `:(literal)${path}`]),
    // At a server's start: folders left by one that stopped are put away, except those of the
    // conversations still open in tabs.
    async sweep(open: Set<string>) {
      for (const c of [...all.values()]) {
        if (!c.live || elsewhere(c)) continue;
        try {
          if (!existsSync(c.dir)) await this.look(c);
          else if (c.session && open.has(c.session)) { c.pid = process.pid; save(c); }
          else await this.park(c);
        } catch (e) { console.error(`copy ${c.id}: ${e}`); }
      }
      for (const c of [...all.values()]) if (!c.base) await this.remove(c).catch(() => {}); // it was being made
    },
  };
}
export type Copies = ReturnType<typeof createCopies>;
