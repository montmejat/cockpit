// An agent's own copy of the project: its work is never lost, the owner's files are only written
// when nothing clashes, and nothing is left behind.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";

const state = mkdtempSync(join(tmpdir(), "cockpit-state-"));
process.env.COCKPIT_STATE = state; // before the modules read it
const { createCopies } = await import("../src/copies.ts");
const { isTrusted, loadGuardrails, trust } = await import("../src/guardrails.ts");
const { turnStart, turnEnd, turnTool } = await import("../src/recorder.ts");
const { listTurns } = await import("../src/turns.ts");
test.after(() => rmSync(state, { recursive: true, force: true }));

const put = (d: string, f: string, text: string) => { mkdirSync(dirname(join(d, f)), { recursive: true }); writeFileSync(join(d, f), text); };
const get = (d: string, f: string) => readFileSync(join(d, f), "utf8");
const sh = (d: string, ...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: d, encoding: "utf8" }).trim();
const LINES = "1\n2\n3\n4\n5\n6\n7\n8\n9\n";

function project(t: { after(f: () => void): void }) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "cockpit-copy-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  sh(root, "init", "-q");
  put(root, ".gitignore", "node_modules/\n.env\n");
  put(root, "a.txt", LINES); put(root, "src/b.txt", "b\n"); put(root, "gone.txt", "x\n");
  sh(root, "add", "-A"); sh(root, "commit", "-qm", "x");
  const c = createCopies(root, basename(root));
  return { root, c };
}
const worktrees = (root: string) => sh(root, "worktree", "list", "--porcelain").split("\n").filter((l) => l.startsWith("worktree ")).length;
const homeOf = (root: string) => join(state, "copies", readdirSync(join(state, "copies")).find((d) => d.startsWith(basename(root)))!);

test("a copy is the project as it is: uncommitted, untracked and ignored files too, and apart from it", async (t) => {
  const { root, c } = project(t);
  put(root, "a.txt", "mine\n" + LINES); put(root, "new.txt", "n\n"); rmSync(join(root, "gone.txt"));
  put(root, ".env", "KEY=1\n"); put(root, "node_modules/x/index.js", "x");
  sh(root, "add", "src"); put(root, "src/b.txt", "staged\n"); sh(root, "add", "src/b.txt");
  const before = sh(root, "status", "--porcelain");
  const copy = await c.create("s");
  assert.equal(get(copy.dir, "a.txt"), "mine\n" + LINES);
  assert.equal(get(copy.dir, "new.txt"), "n\n");
  assert.equal(get(copy.dir, ".env"), "KEY=1\n");
  assert.equal(get(copy.dir, "node_modules/x/index.js"), "x");
  assert.equal(existsSync(join(copy.dir, "gone.txt")), false);
  assert.deepEqual(await c.look(copy), []); // none of that is its work
  put(copy.dir, "a.txt", "theirs");
  assert.equal(get(root, "a.txt"), "mine\n" + LINES);
  assert.equal(sh(root, "status", "--porcelain"), before); // nor is the owner's index touched
  assert.equal(basename(copy.dir), basename(root)); // its turns are recorded as the project's
});

test("bring in: edits, new, deleted, executable and linked files, merged with the owner's own edits", async (t) => {
  const { root, c } = project(t);
  const copy = await c.create("s");
  put(copy.dir, "a.txt", LINES.replace("9", "nine"));
  put(copy.dir, "deep/er/new.sh", "#!/bin/sh\n"); chmodSync(join(copy.dir, "deep/er/new.sh"), 0o755);
  symlinkSync("a.txt", join(copy.dir, "link"));
  rmSync(join(copy.dir, "src/b.txt"));
  put(root, "a.txt", LINES.replace("1", "one")); // meanwhile, elsewhere in the same file
  put(root, "other.txt", "o\n"); sh(root, "add", "other.txt");
  assert.deepEqual((await c.look(copy)).map((f) => f.st + f.path), ["Ma.txt", "Adeep/er/new.sh", "Alink", "Dsrc/b.txt"]);
  const r = await c.bring(copy);
  assert.deepEqual(r.clash, []);
  assert.equal(get(root, "a.txt"), LINES.replace("1", "one").replace("9", "nine"));
  assert.ok(statSync(join(root, "deep/er/new.sh")).mode & 0o100);
  assert.equal(readlinkSync(join(root, "link")), "a.txt");
  assert.equal(existsSync(join(root, "src")), false); // the folder it emptied too
  assert.equal(sh(root, "diff", "--cached", "--name-only"), "other.txt"); // what was staged, no more
  await c.remove(copy);
  assert.equal(worktrees(root), 1);
  assert.deepEqual(readdirSync(homeOf(root)), []);
  assert.deepEqual(readdirSync(root).filter((f) => f.includes("cockpit-new")), []);
});

test("dependencies, cloned or linked, are never part of its work", async (t) => {
  for (const pattern of ["node_modules/", "node_modules"]) {
    const { root, c } = project(t);
    put(root, ".gitignore", pattern + "\n"); put(root, "node_modules/x/i.js", "x"); put(root, "web/node_modules/y/i.js", "y");
    const copy = await c.create("s");
    assert.equal(get(copy.dir, "web/node_modules/y/i.js"), "y");
    put(copy.dir, "a.txt", "work\n");
    assert.deepEqual((await c.look(copy)).map((f) => f.path), ["a.txt"]);
    assert.deepEqual((await c.bring(copy)).files.map((f) => f.path), ["a.txt"]);
    await c.remove(copy);
    assert.equal(get(root, "node_modules/x/i.js"), "x"); // a link's target stays
  }
});

test("what the agent committed in its copy comes in as files", async (t) => {
  const { root, c } = project(t);
  const copy = await c.create("s"), head = sh(root, "rev-parse", "HEAD");
  put(copy.dir, "a.txt", "done\n"); sh(copy.dir, "commit", "-qam", "y");
  await c.bring(copy);
  assert.equal(get(root, "a.txt"), "done\n");
  assert.equal(sh(root, "rev-parse", "HEAD"), head);
});

test("a clash writes nothing; sorted out in the copy, it comes in", async (t) => {
  const { root, c } = project(t);
  const copy = await c.create("s");
  put(copy.dir, "a.txt", LINES.replace("5", "theirs")); put(copy.dir, "fine.txt", "f\n");
  put(root, "a.txt", LINES.replace("5", "mine"));
  assert.deepEqual((await c.bring(copy)).clash, ["a.txt"]);
  assert.equal(get(root, "a.txt"), LINES.replace("5", "mine"));
  assert.equal(existsSync(join(root, "fine.txt")), false);
  assert.deepEqual(await c.merge(copy), ["a.txt"]);
  assert.match(get(copy.dir, "a.txt"), /<<<<<<< [^]*mine[^]*=======[^]*theirs/);
  const again = await c.bring(copy); // not while the markers are there
  assert.deepEqual([again.clash, again.unresolved], [["a.txt"], true]);
  assert.equal(get(root, "a.txt"), LINES.replace("5", "mine"));
  put(copy.dir, "a.txt", LINES.replace("5", "both"));
  assert.deepEqual((await c.bring(copy)).clash, []);
  assert.equal(get(root, "a.txt"), LINES.replace("5", "both"));
  assert.equal(get(root, "fine.txt"), "f\n");
});

test("a file one deleted and the other edited is a clash", async (t) => {
  const { root, c } = project(t);
  const copy = await c.create("s");
  put(copy.dir, "a.txt", "edited\n");
  rmSync(join(root, "a.txt"));
  assert.deepEqual((await c.bring(copy)).clash, ["a.txt"]);
  assert.equal(existsSync(join(root, "a.txt")), false);
});

test("put away, its folder is gone and its work isn't: brought in as it is, or made again", async (t) => {
  const { root, c } = project(t);
  const copy = await c.create("s"), two = await c.create("s2"), none = await c.create("s3");
  put(copy.dir, "a.txt", "work\n"); put(two.dir, "n.txt", "n\n"); sh(two.dir, "add", "-A"); sh(two.dir, "commit", "-qm", "z");
  assert.equal(await c.park(copy), true); assert.equal(await c.park(two), true);
  assert.equal(await c.park(none), false); // nothing in it: forgotten
  assert.equal(worktrees(root), 1);
  assert.deepEqual([existsSync(copy.dir), existsSync(two.dir)], [false, false]);
  const later = createCopies(root, basename(root)); // another server, later
  assert.equal(later.of("s3"), null);
  const back = later.of("s2")!;
  assert.deepEqual(back.files.map((f) => f.path), ["n.txt"]);
  await later.revive(back);
  assert.equal(get(back.dir, "n.txt"), "n\n");
  put(back.dir, "n.txt", "more\n");
  await later.bring(back);
  assert.equal(get(root, "n.txt"), "more\n");
  await later.bring(later.of("s")!); // without its folder
  assert.equal(get(root, "a.txt"), "work\n");
});

test("a path is used again once free, not before", async (t) => {
  const { c } = project(t);
  const a = await c.create("a"), b = await c.create("b");
  assert.notEqual(a.dir, b.dir);
  put(b.dir, "n.txt", "n"); await c.park(b);
  await c.remove(a);
  const next = await c.create("n"), more = await c.create("m");
  assert.equal(next.dir, a.dir);
  assert.notEqual(more.dir, b.dir); // put away, but still there
  assert.deepEqual([await c.look(next), b.files.map((f) => f.path)], [[], ["n.txt"]]);
});

test("discarding can be undone", async (t) => {
  const { root, c } = project(t);
  const copy = await c.create("s");
  put(copy.dir, "a.txt", "work\n");
  await c.discard(copy);
  assert.deepEqual([existsSync(copy.dir), worktrees(root), copy.status], [false, 1, "discarded"]);
  await c.undo(copy);
  await c.bring(copy);
  assert.equal(get(root, "a.txt"), "work\n");
});

test("after a crash: folders are put away, but not an open conversation's nor another window's", async (t) => {
  const { root, c } = project(t);
  const open = await c.create("open"), lost = await c.create("lost"), theirs = await c.create("theirs"), made = await c.create("made");
  for (const x of [open, lost, theirs]) put(x.dir, "a.txt", x.session + "\n");
  const set = (x: typeof open, o: object) => writeFileSync(join(dirname(x.dir), "copy.json"), JSON.stringify({ ...x, ...o }));
  set(open, { pid: 2 ** 30 }); set(lost, { pid: 2 ** 30 }); set(theirs, { pid: process.ppid }); set(made, { pid: 2 ** 30, base: "" });
  const next = createCopies(root, basename(root));
  assert.equal(next.of("theirs"), null);
  await next.sweep(new Set(["open"]));
  assert.deepEqual([open, lost, theirs, made].map((x) => existsSync(x.dir)), [true, false, true, false]);
  assert.equal(next.of("open")!.pid, process.pid);
  assert.equal(get(root, "a.txt"), LINES);
  await next.bring(next.of("lost")!);
  assert.equal(get(root, "a.txt"), "lost\n");
});

test("the owner's own worktrees and branches stay as they are", async (t) => {
  const { root, c } = project(t);
  const own = mkdtempSync(join(tmpdir(), "cockpit-own-"));
  t.after(() => rmSync(own, { recursive: true, force: true }));
  sh(root, "worktree", "add", "-q", "-b", "side", join(own, "w"));
  rmSync(join(own, "w"), { recursive: true }); // on a disk that isn't there now
  const refs = sh(root, "for-each-ref");
  const copy = await c.create("s");
  rmSync(copy.dir, { recursive: true }); // and its folder deleted behind cockpit's back
  await c.remove(copy);
  assert.equal(worktrees(root), 2);
  assert.equal(sh(root, "for-each-ref"), refs);
});

test("guardrails: trusted in the copy as in the project, until its commands change; gone with it", async (t) => {
  const { root, c } = project(t);
  put(root, ".cockpit/guardrails.json", JSON.stringify({ checks: [{ id: "x", name: "X", run: "true" }], rules: [] }));
  trust(root, loadGuardrails(root).g!);
  const copy = await c.create("s");
  assert.equal(isTrusted(copy.dir, loadGuardrails(copy.dir).g!), true);
  put(copy.dir, ".cockpit/guardrails.json", JSON.stringify({ checks: [{ id: "x", name: "X", run: "false" }], rules: [] }));
  assert.equal(isTrusted(copy.dir, loadGuardrails(copy.dir).g!), false);
  await c.remove(copy);
  assert.doesNotMatch(readFileSync(join(state, "trusted-checks.json"), "utf8"), new RegExp(copy.dir));
});

test("a turn in a copy is one of the project's, with its files named as there", async (t) => {
  const { root, c } = project(t);
  const copy = await c.create("s"), hook = { cwd: copy.dir, session_id: "s" };
  turnStart({ ...hook, prompt: "p" });
  put(copy.dir, "src/b.txt", "y");
  turnTool({ ...hook, tool_name: "Edit", tool_input: { file_path: join(copy.dir, "src/b.txt") } });
  turnEnd(hook);
  const [turn] = listTurns(basename(root));
  assert.deepEqual([turn.status, turn.touched.map((x) => x.file)], ["done", ["src/b.txt"]]);
  assert.equal(readdirSync(join(state, "snapshots")).filter((d) => d.startsWith(basename(root))).length, 1);
});

test("a project that can't be copied says why", async (t) => {
  const { root, c } = project(t);
  put(root, ".gitmodules", "");
  await assert.rejects(c.create("s"), /submodules/);
  await assert.rejects(createCopies(join(root, "src"), "src").create("s"), /inside a bigger repository/);
  const bare = mkdtempSync(join(tmpdir(), "cockpit-no-"));
  t.after(() => rmSync(bare, { recursive: true, force: true }));
  await assert.rejects(createCopies(bare, "no").create("s"), /isn't a git repository/);
  assert.equal(lstatSync(root).isDirectory(), true);
});
