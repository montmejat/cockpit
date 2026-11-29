// The chat's tabs, and when an agent's process may end, with a stand-in for Claude Code.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const state = mkdtempSync(join(tmpdir(), "cockpit-state-"));
process.env.COCKPIT_STATE = state; // before the modules read it
const { createChat } = await import("../src/chat.ts");
test.after(() => rmSync(state, { recursive: true, force: true }));

// Sessions the test feeds by hand: each `run` waits for messages pushed to it.
function fake() {
  const runs: { push(m: object): void; ended: boolean }[] = [];
  const run = (({ options }: any) => {
    const buf: object[] = [];
    let wake = () => {};
    const r = { ended: false, push(m: object) { buf.push(m); wake(); } };
    options.abortController.signal.addEventListener("abort", () => { r.ended = true; wake(); });
    runs.push(r);
    return {
      async *[Symbol.asyncIterator]() { while (!r.ended) { while (buf.length) yield buf.shift(); await new Promise<void>((ok) => (wake = ok)); } },
      getContextUsage: async () => null, interrupt: async () => {}, setModel: async () => {},
    };
  }) as any;
  return { runs, run };
}
const settle = () => new Promise((r) => setTimeout(r, 20));
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
let n = 0;
function chat(t: { after(f: () => void): void }, name = "p" + ++n) {
  const root = mkdtempSync(join(tmpdir(), "cockpit-chat-"));
  const f = fake();
  const c = createChat(root, name, { read: () => "" } as any, {} as any, undefined, () => null, undefined, f.run);
  t.after(() => { c.close(); rmSync(root, { recursive: true, force: true }); });
  const tabs = (p = 0) => c.snapshot().tabs[p];
  return { c, tabs, name, ...f };
}
const init = (n: number) => ({ type: "system", subtype: "init", session_id: uuid(n) });
const jobs = (...ids: string[]) => ({ type: "system", subtype: "background_tasks_changed", tasks: ids.map((id) => ({ task_id: id, description: id, task_type: "shell" })) });
const result = { type: "result", subtype: "success", uuid: "r" };

test("a new conversation is a tab; the one left keeps working, then is put away but keeps its tab, unread", async (t) => {
  const { c, tabs, runs } = chat(t);
  c.reset(0);
  assert.equal(tabs().keys.length, 1); // the first one is still empty: no second empty tab
  c.send(0, "hello");
  runs[0].push(init(1)); await settle();
  const first = tabs().on;
  c.reset(0);
  assert.equal(tabs().keys.length, 2);
  assert.notEqual(tabs().on, first);
  assert.equal(runs[0].ended, false);
  runs[0].push(result); await settle();
  assert.equal(runs[0].ended, true);
  const a = c.snapshot().agents.find((x) => x.key === first)!;
  assert.deepEqual([a.unread, a.busy, a.session], [true, false, uuid(1)]);
  c.pick(0, first);
  assert.equal(c.snapshot().agents.find((x) => x.key === first)!.unread, false);
});

test("an agent out of sight isn't ended while it has background jobs, nor before the reply they wake it for", async (t) => {
  const { c, runs } = chat(t);
  c.send(0, "build it");
  runs[0].push(init(2)); runs[0].push(jobs("build")); runs[0].push(result); await settle();
  c.reset(0); // idle, but its build runs
  assert.equal(runs[0].ended, false);
  runs[0].push(jobs()); await settle();
  runs[0].push({ type: "stream_event", event: { type: "message_start", message: { id: "m" } } }); await settle();
  assert.equal(c.snapshot().agents.find((a) => a.session === uuid(2))!.busy, true);
  assert.equal(runs[0].ended, false);
  runs[0].push(result); await settle();
  assert.equal(runs[0].ended, true);
});

test("closing tabs: the neighbour shows, a working agent goes on, the last tab leaves a new conversation", async (t) => {
  const { c, tabs, runs } = chat(t);
  c.send(0, "one");
  runs[0].push(init(3)); await settle();
  const one = tabs().on;
  c.reset(0);
  c.closeTab(0, tabs().on);
  assert.deepEqual(tabs().keys, [one]);
  c.closeTab(0, one);
  assert.equal(tabs().keys.length, 1);
  assert.notEqual(tabs().on, one);
  const a = c.snapshot().agents.find((x) => x.key === one)!;
  assert.deepEqual([a.busy, a.tab], [true, null]);
  assert.equal(runs[0].ended, false);
  // opened again from the history: its running agent, in the empty tab's place
  assert.deepEqual(await c.open(0, uuid(3)), { pane: c.snapshot().panes[0].pane });
  assert.deepEqual(tabs().keys, [one]);
});

test("a conversation has one tab: opening it from another pane goes to the pane it is in", async (t) => {
  const { c, tabs, runs } = chat(t);
  c.send(0, "one");
  runs[0].push(init(4)); await settle();
  const first = c.snapshot().panes[0].pane, { pane } = c.split();
  assert.deepEqual(await c.open(pane, uuid(4)), { pane: first });
  assert.equal(tabs(1).keys.length, 1);
  c.closeTab(pane, tabs(1).on); // a pane's last tab closes the pane
  assert.equal(c.snapshot().panes.length, 1);
});

test("tabs survive a restart", async (t) => {
  const { c, tabs, runs, name } = chat(t);
  for (const n of [5, 6]) {
    c.reset(0); c.send(0, "x");
    runs.at(-1)!.push(init(n)); await settle();
  }
  assert.equal(tabs().keys.length, 2);
  c.pick(0, tabs().keys[0]);
  c.close();
  const again = chat(t, name);
  assert.equal(again.tabs().keys.length, 2);
  assert.deepEqual(again.c.snapshot().agents.map((a) => a.session), [uuid(5), uuid(6)]);
  assert.equal(again.c.snapshot().panes[0].session, uuid(5));
});
