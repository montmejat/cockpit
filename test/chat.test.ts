// The chat's tabs and their panes, and when an agent's process may end, with a stand-in for Claude Code.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const state = mkdtempSync(join(tmpdir(), "cockpit-state-"));
process.env.COCKPIT_STATE = state; // before the modules read it
const { createChat, outside } = await import("../src/chat.ts");
const { outDir } = await import("../src/turns.ts");
test.after(() => rmSync(state, { recursive: true, force: true }));

// Sessions the test feeds by hand: each `run` waits for messages pushed to it.
function fake() {
  const runs: { push(m: object): void; ended: boolean; cwd: string; options: any; said: string[] }[] = [];
  const run = (({ options, prompt }: any) => {
    const buf: object[] = [];
    let wake = () => {};
    const r = { ended: false, cwd: options.cwd, options, said: [] as string[], push(m: object) { buf.push(m); wake(); } };
    options.abortController.signal.addEventListener("abort", () => { r.ended = true; wake(); });
    runs.push(r);
    void (async () => { for await (const m of prompt) r.said.push(m.message.content); })();
    return {
      async *[Symbol.asyncIterator]() { while (!r.ended) { while (buf.length) yield buf.shift(); await new Promise<void>((ok) => (wake = ok)); } },
      getContextUsage: async () => null, interrupt: async () => {}, setModel: async () => {},
    };
  }) as any;
  return { runs, run };
}
const settle = () => new Promise((r) => setTimeout(r, 60));
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
let n = 0;
function chat(t: { after(f: () => void): void }, name = "p" + ++n, root = mkdtempSync(join(tmpdir(), "cockpit-chat-"))) {
  const f = fake();
  const c = createChat(root, name, { read: () => "" } as any, {} as any, undefined, () => null, undefined, f.run);
  t.after(() => { c.close(); rmSync(root, { recursive: true, force: true }); });
  // Each tab's top conversation (agent's key), the shown tab's, and the tab a conversation is in.
  const keys = () => c.snapshot().tabs.map((x) => x.panes[0].key);
  const shown = () => { const s = c.snapshot(); return s.tabs.find((x) => x.id === s.on)!.panes[0].key; };
  const tabOf = (key: number) => c.snapshot().tabs.find((x) => x.panes.some((p) => p.key === key))!.id;
  return { c, keys, shown, tabOf, name, ...f };
}
const init = (n: number) => ({ type: "system", subtype: "init", session_id: uuid(n) });
const jobs = (...ids: string[]) => ({ type: "system", subtype: "background_tasks_changed", tasks: ids.map((id) => ({ task_id: id, description: id, task_type: "shell" })) });
const result = { type: "result", subtype: "success", uuid: "r" };
// The shown tab's top pane.
const top = (c: any) => { const s = c.snapshot(); return s.panes.find((p: any) => p.pane === s.ids[0]); };

test("a new conversation is a tab; the one left keeps working, then is put away but keeps its tab, unread", async (t) => {
  const { c, keys, shown, tabOf, runs } = chat(t);
  c.reset();
  assert.equal(keys().length, 1); // the first one is still empty: no second empty tab
  c.send(0, "hello");
  runs[0].push(init(1)); await settle();
  const first = shown(), firstTab = tabOf(first);
  c.reset();
  assert.equal(keys().length, 2);
  assert.notEqual(shown(), first);
  assert.equal(runs[0].ended, false);
  runs[0].push(result); await settle();
  assert.equal(runs[0].ended, true);
  const a = c.snapshot().agents.find((x) => x.key === first)!;
  assert.deepEqual([a.unread, a.busy, a.session], [true, false, uuid(1)]);
  c.pick(firstTab);
  assert.equal(c.snapshot().agents.find((x) => x.key === first)!.unread, false);
});

test("an agent out of sight isn't ended while it has background jobs, nor before the reply they wake it for", async (t) => {
  const { c, runs } = chat(t);
  c.send(0, "build it");
  runs[0].push(init(2)); runs[0].push(jobs("build")); runs[0].push(result); await settle();
  c.reset(); // idle, but its build runs
  assert.equal(runs[0].ended, false);
  runs[0].push(jobs()); await settle();
  runs[0].push({ type: "stream_event", event: { type: "message_start", message: { id: "m" } } }); await settle();
  assert.equal(c.snapshot().agents.find((a) => a.session === uuid(2))!.busy, true);
  assert.equal(runs[0].ended, false);
  runs[0].push(result); await settle();
  assert.equal(runs[0].ended, true);
});

test("closing tabs: the neighbour shows, a working agent goes on, the last tab leaves a new conversation", async (t) => {
  const { c, keys, shown, tabOf, runs } = chat(t);
  c.send(0, "one");
  runs[0].push(init(3)); await settle();
  const one = shown();
  c.reset();
  c.closeTab(c.snapshot().on);
  assert.deepEqual(keys(), [one]);
  c.closeTab(tabOf(one));
  assert.equal(keys().length, 1);
  assert.notEqual(shown(), one);
  const a = c.snapshot().agents.find((x) => x.key === one)!;
  assert.deepEqual([a.busy, a.tab], [true, null]);
  assert.equal(runs[0].ended, false);
  // opened again from the history: its running agent, in the empty tab's place
  assert.deepEqual(await c.open(0, uuid(3)), { pane: top(c).pane });
  assert.deepEqual(keys(), [one]);
});

test("a conversation is in one pane: opening it from another goes to the pane it is in, in its tab", async (t) => {
  const { c, keys, runs } = chat(t);
  c.send(0, "one");
  runs[0].push(init(4)); await settle();
  const first = top(c).pane, { pane } = c.split(first);
  assert.deepEqual(c.snapshot().tabs[0].panes.map((p) => p.pane), [first, pane]); // split: in the same tab
  assert.deepEqual(await c.open(pane, uuid(4)), { pane: first });
  assert.equal(c.snapshot().tabs[0].panes.length, 2);
  c.reset(); // another tab: the split one keeps its panes
  assert.equal(keys().length, 2);
  assert.deepEqual(c.snapshot().ids.length, 1);
  await c.open(c.snapshot().ids[0], uuid(4)); // back to it
  assert.deepEqual(c.snapshot().ids, [first, pane]);
  c.closePane(pane);
  assert.deepEqual(c.snapshot().ids, [first]);
  c.closePane(first); // a tab's last pane closes the tab
  assert.equal(keys().length, 1);
});

test("panes with tabs of their own, as cockpit kept them before, become tabs", async (t) => {
  const { c, keys, name } = chat(t);
  c.close();
  writeFileSync(join(outDir(name), "chats", "current.json"), JSON.stringify({ sessions: [uuid(7), uuid(8)], tabs: [[uuid(7), uuid(9)], [uuid(8)]], model: "opus" }));
  const again = chat(t, name);
  const s = again.c.snapshot();
  assert.deepEqual(s.tabs.map((x) => x.panes.length), [2, 1]);
  assert.deepEqual(s.ids.map((id) => s.panes.find((p) => p.pane === id)!.session), [uuid(7), uuid(8)]);
  assert.equal(again.keys().length, 2);
  void keys;
});

// Two agents on a git project: the first works in the owner's files.
async function two(t: { after(f: () => void): void }, name?: string) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "cockpit-chat-")));
  execFileSync("sh", ["-c", "git init -q . && printf '1\\n2\\n3\\n' > a.txt && git add -A && git -c user.name=t -c user.email=t@t commit -qm x"], { cwd: root });
  const x = chat(t, name ?? "p" + ++n, root);
  const ids = [n * 100 + 1, n * 100 + 2];
  x.c.send(0, "first");
  x.runs[0].push(init(ids[0])); await settle();
  x.c.reset();
  x.c.send(0, "second");
  await until(() => x.runs.length === 2);
  x.runs[1].push(init(ids[1])); await settle();
  const view = () => top(x.c).copy;
  return { ...x, root, ids, view, copy: x.runs[1].cwd };
}
async function until(f: () => unknown) { for (let i = 0; i < 400; i++) { if (f()) return; await new Promise((r) => setTimeout(r, 10)); } throw new Error("waited too long"); }
const notes = (c: any) => top(c).items.filter((i: any) => i.kind === "note").map((i: any) => i.text).join("\n");

test("an agent started while another works gets its own copy, brought in on demand", async (t) => {
  const { c, runs, root, view, copy } = await two(t);
  assert.equal(runs[0].cwd, root);
  assert.notEqual(copy, root);
  assert.match(runs[1].options.systemPrompt.append, /your own copy of the project/);
  writeFileSync(join(copy, "a.txt"), "1\n2\nthree\n");
  await assert.rejects(c.copy(0, "bring"), /still working/);
  runs[1].push(result);
  await until(() => view()?.files.length === 1);
  assert.equal(runs[1].ended, false); // shown: kept for the next message
  assert.equal((await c.copyDiff(view()!.id, "a.txt")).patch.includes("+three"), true);
  await c.copy(0, "bring");
  assert.equal(readFileSync(join(root, "a.txt"), "utf8"), "1\n2\nthree\n");
  assert.deepEqual([view(), existsSync(copy), runs[1].ended], [null, false, true]);
  assert.match(notes(c), /Brought in: 1 file, not committed/);
  // its next turn, with the first agent done, is in the owner's files
  runs[0].push(result); await settle();
  c.send(0, "more");
  assert.equal(runs[2].cwd, root);
  await settle();
  const [note, said] = runs[2].said[0] as any; // where its copy's files are now, before the message
  assert.match(note.text, /^<cockpit-place>[^]*changes are in the owner's files now/);
  assert.ok(note.text.includes(`use the same path under ${root}`));
  assert.equal(said.text, "more");
  runs[2].push(result); await settle();
  c.send(0, "again"); await settle();
  assert.equal(runs[2].said[1], "again"); // said once
});

test("a copy its agent changed nothing in is gone at the end of the turn", async (t) => {
  const { runs, view, copy } = await two(t);
  assert.equal(existsSync(copy), true);
  runs[1].push(result);
  await until(() => !view() && !existsSync(copy));
});

test("clash: nothing is written, then the agent is asked to sort it out in its copy", async (t) => {
  const { c, runs, root, view, copy } = await two(t);
  writeFileSync(join(copy, "a.txt"), "1\ntheirs\n3\n"); writeFileSync(join(root, "a.txt"), "1\nmine\n3\n");
  runs[1].push(result);
  await until(() => view()?.files.length);
  await c.copy(0, "bring");
  assert.deepEqual(view()!.clash, ["a.txt"]);
  assert.equal(readFileSync(join(root, "a.txt"), "utf8"), "1\nmine\n3\n");
  await c.copy(0, "fix"); await settle();
  assert.match(runs[1].said.at(-1)!, /these clash: a\.txt/);
  assert.match(readFileSync(join(copy, "a.txt"), "utf8"), /<<<<<<</);
  writeFileSync(join(copy, "a.txt"), "1\nboth\n3\n");
  runs[1].push(result); await settle();
  await c.copy(0, "bring");
  assert.equal(readFileSync(join(root, "a.txt"), "utf8"), "1\nboth\n3\n");
});

test("its tab closed, the folder goes and the work stays with the conversation, also after a restart", async (t) => {
  const { c, runs, root, view, copy, ids, name } = await two(t);
  writeFileSync(join(copy, "a.txt"), "work\n");
  runs[1].push(result);
  await until(() => view()?.files.length);
  c.closeTab(c.snapshot().on);
  await until(() => !existsSync(copy));
  c.close();
  const again = chat(t, name, root);
  await again.c.open(0, uuid(ids[1]));
  const v = top(again.c).copy!;
  assert.deepEqual(v.files.map((f) => f.path), ["a.txt"]);
  // going on with it is in the copy again
  again.c.send(0, "go on");
  await until(() => again.runs.length === 1);
  assert.equal(again.runs[0].cwd, copy);
  again.runs[0].push(init(ids[1])); again.runs[0].push(result); await settle();
  await again.c.copy(0, "discard");
  assert.equal(top(again.c).copy!.status, "discarded");
  assert.equal(existsSync(copy), false);
  await again.c.copy(0, "undo");
  await again.c.copy(0, "bring");
  assert.equal(readFileSync(join(root, "a.txt"), "utf8"), "work\n");
});

test("stopped while its copy is made: the message isn't sent and nothing stays", async (t) => {
  const { c, runs } = await two(t);
  c.reset();
  c.send(0, "third");
  await c.stop(0);
  await until(() => !top(c).busy);
  await until(() => !top(c).copy);
  assert.equal(runs.length, 2);
});

test("in a copy, the owner's files are out of bounds", () => {
  const no = (input: object) => outside("/p/cockpit", "/s/cockpit", input);
  assert.match(no({ file_path: "/p/cockpit/src/a.ts" })!, /use \/s\/cockpit/);
  for (const command of ["cd /p/cockpit && ls", "cat /p/cockpit/a", "git -C '/p/cockpit' diff", "ls /p/cockpit."]) assert.ok(no({ command }), command);
  for (const command of ["ls /p/cockpit-two", "ls /p/cockpit.old/x", "cat /s/cockpit/a", "ls"]) assert.equal(no({ command }), null, command);
});

test("tabs survive a restart", async (t) => {
  const { c, keys, tabOf, runs, name } = chat(t);
  for (const n of [5, 6]) {
    c.reset(); c.send(0, "x");
    runs.at(-1)!.push(init(n)); runs.at(-1)!.push(result); await settle();
  }
  assert.equal(keys().length, 2);
  c.pick(tabOf(keys()[0]));
  c.close();
  const again = chat(t, name);
  assert.equal(again.keys().length, 2);
  assert.equal(again.c.snapshot().on, again.c.snapshot().tabs[0].id);
  assert.deepEqual(again.c.snapshot().agents.map((a) => a.session), [uuid(5), uuid(6)]);
  assert.equal(top(again.c).session, uuid(5));
});
