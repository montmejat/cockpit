// Fixing cockpit from cockpit: what the owner draws goes to the chat on the checkout; the next
// drawing goes into the same conversation (a fix takes a few rounds), until they start a new fix.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const report = (note: string, fresh = false) => ({
  note, fresh, image: null,
  marks: [{ box: { x: 10, y: 20, w: 30, h: 40 }, elements: ['nav#side > div.stabs.segs > div.seg "Git"'] }],
  view: { project: "limb-stack", width: 1400, height: 900, scale: 1, agent: "WebKitGTK", tab: "git" },
});

test("a drawing starts a fix; the next one is another round in its conversation; a new fix starts another", async (t) => {
  const state = mkdtempSync(join(tmpdir(), "cockpit-selffix-"));
  t.after(() => rmSync(state, { recursive: true, force: true }));
  process.env.COCKPIT_STATE = state; // before the module reads it
  const { currentFix, forgetFix, sendReport } = await import("../src/selffix.ts");

  const sent: { pane: unknown; text: string }[] = [], opened: string[] = [];
  let panes: { pane: number; session: string | null }[] = [];
  const chat = {
    reset: () => { panes = [...panes, { pane: panes.length + 1, session: null }]; return { pane: panes.length }; },
    open: async (_p: unknown, id: string) => { opened.push(id); return { pane: panes.find((p) => p.session === id)!.pane }; },
    send: (pane: unknown, text: string) => { sent.push({ pane, text }); },
    snapshot: () => ({ panes }),
  };
  await assert.rejects(sendReport(chat, { ...report(""), marks: [] }), /a note or marks/);

  const a = await sendReport(chat, report("the review icon breaks the line"));
  assert.match(sent[0].text, /drew around something wrong/);
  assert.match(sent[0].text, /the review icon breaks the line/);
  assert.match(sent[0].text, /shot:webkit/);
  assert.match(sent[0].text, /no screenshot/);
  assert.match(sent[0].text, /div\.seg "Git"/);
  assert.equal(currentFix(), null, "no session yet");
  // its agent starts: the conversation gets its session, and is the fix under way
  panes = panes.map((p) => (p.pane === a.pane ? { ...p, session: "11111111-1111-1111-1111-111111111111" } : p));
  await wait(1200);
  assert.equal(currentFix(), "11111111-1111-1111-1111-111111111111");

  const b = await sendReport(chat, report("still too close"));
  assert.equal(b.pane, a.pane);
  assert.deepEqual(opened, ["11111111-1111-1111-1111-111111111111"]);
  assert.match(sent[1].text, /Another round/);

  forgetFix();
  const c = await sendReport(chat, report("something else"));
  assert.notEqual(c.pane, a.pane);
  assert.match(sent[2].text, /drew around something wrong/, "a new fix gets the whole brief");
  const d = await sendReport(chat, report("and a fresh one", true));
  assert.notEqual(d.pane, c.pane);
});
