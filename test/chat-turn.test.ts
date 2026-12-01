// The end of an agent's turn in the chat: recorded, then checked. The agent is sent back for what
// it broke, not for what was already broken, and not again when a round changed nothing.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

const state = mkdtempSync(join(tmpdir(), "cockpit-state-"));
process.env.COCKPIT_STATE = state; // before the modules read it
const { turnChecks, otherOf } = await import("../src/chat-turn.ts");
const { isTrusted, trust, loadGuardrails } = await import("../src/guardrails.ts");
const { listTurns } = await import("../src/turns.ts");

function project(t: { after(f: () => void): void }) {
  const root = mkdtempSync(join(tmpdir(), "cockpit-turn-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  execFileSync("git", ["init", "-q", root]);
  mkdirSync(join(root, ".cockpit"));
  return root;
}
const noIndex = { fresh: async () => ({ modules: [] }) as any };
function run(root: string) {
  const notes: string[] = [];
  const c = turnChecks({ root, project: basename(root), index: noIndex, workspace: () => null, note: (t) => notes.push(t) });
  const hook = { cwd: root, session_id: "s1", prompt: "do it" };
  return { c, notes, hook, edit: (f: string) => { writeFileSync(join(root, f), "x"); c.beforeEdit({ ...hook, tool_name: "Write", tool_input: { file_path: join(root, f) } }); c.afterEdit({ ...hook, tool_name: "Write", tool_input: { file_path: join(root, f) } }); } };
}

test("a turn is recorded: snapshot, files touched, closed when the agent stops", async (t) => {
  const root = project(t);
  const { c, hook, edit } = run(root);
  c.begin(hook);
  edit("a.txt");
  assert.equal(await c.end(hook), null);
  const [turn] = listTurns(basename(root));
  assert.equal(turn.status, "done");
  assert.equal(turn.prompt, "do it");
  assert.deepEqual(turn.touched.map((x) => x.file), ["a.txt"]);
  assert.notEqual(turn.before, turn.after);
});

test("guardrails: sent back for a check the turn broke, not again when nothing changed; not for one already failing", async (t) => {
  const root = project(t);
  writeFileSync(join(root, ".cockpit/guardrails.json"), JSON.stringify({
    checks: [{ id: "flag", name: "Flag", run: "test -f flag" }, { id: "old", name: "Old", run: "false" }], rules: [],
  }));
  trust(root, loadGuardrails(root).g!);
  writeFileSync(join(root, "flag"), "");
  const { c, notes, hook, edit } = run(root);

  c.begin(hook); // nothing edited: no checks
  assert.equal(await c.end(hook), null);
  assert.equal(notes.length, 0);

  c.begin(hook); edit("a.txt"); // both run; "flag" passes, "old" fails, already failing
  assert.equal(await c.end(hook), null);
  assert.ok(notes.some((n) => n.startsWith("Already failing") && n.includes("Old")));

  rmSync(join(root, "flag"));
  c.begin(hook); edit("b.txt");
  const reason = await c.end(hook);
  assert.match(reason ?? "", /This turn broke a check/);
  assert.match(reason ?? "", /Flag failed/);
  assert.doesNotMatch(reason ?? "", /Old failed/);

  assert.equal(await c.end(hook), null); // the same failure again: told, not sent back
  assert.ok(notes.some((n) => n.startsWith("Still failing")));
});

// A shell command, as the hooks see it: looked at before and after.
async function shell(c: ReturnType<typeof run>["c"], hook: object, command: string, cwd: string, more: object = {}) {
  const i = { ...hook, tool_name: "Bash", tool_use_id: command, tool_input: { command, ...more } };
  await c.beforeShell(i);
  try { execFileSync("sh", ["-c", command], { cwd, stdio: "ignore" }); } catch {}
  await c.afterShell(i);
}
function committed(root: string) {
  for (const f of ["a.txt", "b.txt"]) writeFileSync(join(root, f), "one\n");
  execFileSync("git", ["add", "-A"], { cwd: root });
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "x"], { cwd: root });
}
const COMMIT = "git -c user.name=t -c user.email=t@t commit -qam y";

test("files a shell command changes are noted, and only those", async (t) => {
  const root = project(t);
  committed(root);
  const { c, hook } = run(root);
  const touched = async (...commands: string[]) => {
    c.begin(hook);
    for (const x of commands) await shell(c, hook, x, root);
    await c.end(hook);
    const turn = listTurns(basename(root)).sort((a, b) => a.startedAt.localeCompare(b.startedAt)).at(-1)!;
    return [...new Set(turn.touched.map((x) => x.file))].sort();
  };
  assert.deepEqual(await touched("cat a.txt; git status"), []);
  assert.deepEqual(await touched("sed -i s/one/two/ a.txt"), ["a.txt"]);
  assert.deepEqual(await touched("echo three >> a.txt; echo new > c.txt; exit 1"), ["a.txt", "c.txt"]); // already dirty; and the command failed
  assert.deepEqual(await touched("git add c.txt"), []); // staging and committing write nothing
  assert.deepEqual(await touched(COMMIT), []);
  assert.deepEqual(await touched("sed -i s/one/four/ b.txt && " + COMMIT), ["b.txt"]); // edited and committed at once
  assert.deepEqual(await touched("rm b.txt"), ["b.txt"]);
  assert.deepEqual(await touched("git checkout b.txt"), ["b.txt"]);
});

test("guardrails run after a turn that only edited through the shell, also from a background command", async (t) => {
  const root = project(t);
  writeFileSync(join(root, ".cockpit/guardrails.json"), JSON.stringify({ checks: [{ id: "flag", name: "Flag", run: "test ! -f bad" }], rules: [] }));
  committed(root);
  trust(root, loadGuardrails(root).g!);
  const { c, notes, hook } = run(root);
  c.begin(hook); await shell(c, hook, "cat a.txt", root);
  assert.equal(await c.end(hook), null);
  assert.equal(notes.length, 0); // it only read

  c.begin(hook); await shell(c, hook, "echo x > ok", root);
  assert.equal(await c.end(hook), null);
  assert.ok(notes.some((n) => n.includes("1 check pass")));

  c.begin(hook);
  const i = { ...hook, tool_name: "Bash", tool_use_id: "bg", tool_input: { command: "…", run_in_background: true } };
  await c.beforeShell(i); await c.afterShell(i);
  writeFileSync(join(root, "bad"), ""); // written after the command returned
  assert.match((await c.end(hook)) ?? "", /This turn broke a check/);
});

test("a shell change to the guardrails doesn't trust them (it may be a pull)", async (t) => {
  const root = project(t);
  committed(root);
  const { c, hook } = run(root);
  c.begin(hook);
  await shell(c, hook, `echo '{"checks":[{"id":"x","name":"X","run":"true"}],"rules":[]}' > .cockpit/guardrails.json`, root);
  await c.end(hook);
  assert.equal(isTrusted(root, loadGuardrails(root).g!), false);
});

test("untrusted guardrails don't run", async (t) => {
  const root = project(t);
  writeFileSync(join(root, ".cockpit/guardrails.json"), JSON.stringify({ checks: [{ id: "x", name: "X", run: "false" }], rules: [] }));
  const { c, notes, hook, edit } = run(root);
  c.begin(hook); edit("a.txt");
  assert.equal(await c.end(hook), null);
  assert.match(notes.join("\n"), /aren't trusted yet/);
});

test("an edit of the guardrails by the agent trusts them as written", async (t) => {
  const root = project(t);
  const { c, hook } = run(root);
  c.begin(hook);
  writeFileSync(join(root, ".cockpit/guardrails.json"), JSON.stringify({ checks: [{ id: "x", name: "X", run: "true" }], rules: [] }));
  c.afterEdit({ ...hook, tool_name: "Write", tool_input: { file_path: join(root, ".cockpit/guardrails.json") } });
  assert.equal(await c.end(hook), null);
  assert.equal(isTrusted(root, loadGuardrails(root).g!), true);
});

test(".cockpit/ that doesn't match the code sends the agent back, but not twice for the same problems", async (t) => {
  const root = project(t);
  writeFileSync(join(root, ".cockpit/project.json"), JSON.stringify({ summary: "s", features: [{ id: "f", name: "F", status: "working", description: "d", modules: ["nope/mod"] }] }));
  const { c, notes, hook, edit } = run(root);
  c.begin(hook);
  edit("a.txt");
  assert.match((await c.end(hook)) ?? "", /doesn't match the code.*\n- .*nope\/mod/);
  assert.equal(await c.end(hook), null);
  assert.match(notes.at(-1)!, /changed nothing/);
});

test(".cockpit/ problems from before a turn that changed no files are shown once, not sent back", async (t) => {
  const root = project(t);
  writeFileSync(join(root, ".cockpit/project.json"), JSON.stringify({ summary: "s", features: [{ id: "f", name: "F", status: "working", description: "d", modules: ["nope/mod"] }] }));
  const { c, notes, hook } = run(root);
  c.begin(hook);
  assert.equal(await c.end(hook), null);
  assert.match(notes.at(-1)!, /from before this turn/);
  c.begin(hook);
  assert.equal(await c.end(hook), null);
  assert.equal(notes.length, 1);
});

test("an index that couldn't be built isn't taken for missing modules", async (t) => {
  const root = project(t);
  writeFileSync(join(root, ".cockpit/project.json"), JSON.stringify({ summary: "s", features: [{ id: "f", name: "F", status: "working", description: "d", modules: ["nope/mod"] }] }));
  const notes: string[] = [];
  const index = { ...noIndex, error: () => "no compile_commands.json under x" };
  const c = turnChecks({ root, project: basename(root), index, workspace: () => null, note: (t) => notes.push(t) });
  const hook = { cwd: root, session_id: "s1", prompt: "do it" };
  c.begin(hook);
  writeFileSync(join(root, "a.txt"), "x");
  c.afterEdit({ ...hook, tool_name: "Write", tool_input: { file_path: join(root, "a.txt") } });
  assert.equal(await c.end(hook), null);
  assert.match(notes.join("\n"), /not checked: no code index/);
});

test("a file in another project of the workspace, and only there", () => {
  const ws = { dir: "/w", projects: [{ name: "here", path: "/w/a", here: true }, { name: "b", path: "/w/b", here: false }, { name: "outer", path: "/w", here: false }] } as any;
  assert.equal(otherOf(ws, "/w/b/x.ts")?.name, "b");
  assert.equal(otherOf(ws, "/w/a/x.ts"), null); // inside this project, even though /w holds it
  assert.equal(otherOf(ws, "/w/bb/x.ts")?.name, "outer");
  assert.equal(otherOf(ws, "b/x.ts"), null);
  assert.equal(otherOf(null, "/w/b/x.ts"), null);
});

test.after(() => rmSync(state, { recursive: true, force: true }));
