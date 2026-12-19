// The agent's findings in a review: the diff it reads, following a line as the file changes, and
// the two passes with a stand-in for the model.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.COCKPIT_STATE = mkdtempSync(join(tmpdir(), "cockpit-findings-state-"));
const { createFindings, locate, numbered, short } = await import("../src/findings.ts");
const { createGit } = await import("../src/git.ts");

const PATCH = `diff --git a/a.ts b/a.ts
--- a/a.ts
+++ b/a.ts
@@ -1,3 +1,3 @@
 one
-two
+2
 three
diff --git a/package-lock.json b/package-lock.json
--- a/package-lock.json
+++ b/package-lock.json
@@ -1 +1 @@
-a
+b
`;
test("the diff names each line of the new version; lock files are left out, files past the limit are said", () => {
  const { files, skipped } = numbered(PATCH);
  assert.deepEqual(files.map((f) => f.path), ["a.ts"]);
  assert.match(files[0].text, /    1  one\n      -two\n    2 \+2\n    3  three/);
  assert.deepEqual([...files[0].lines], [1, 2, 3]);
  assert.deepEqual(skipped, []);
  assert.deepEqual(numbered(PATCH, 10).skipped, ["a.ts"]);
});
test("a finding follows its line, to the nearest same one, and is gone when it changed", () => {
  assert.equal(locate(["a", "  x"], { line: 2, code: "x" }), 2);
  assert.equal(locate(["x", "", "", "", "x", "b"], { line: 6, code: "x" }), 5);
  assert.equal(locate(["a"], { line: 1, code: "x" }), null);
});
test("a sentence is cut at its word limit", () => {
  assert.equal(short(" a  b ", 2), "a b");
  assert.equal(short("a b, c", 2), "a b…");
});

test("only what survives the second pass is kept, and a dismissed one stays away", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "cockpit-findings-"));
  t.after(() => { rmSync(root, { recursive: true, force: true }); rmSync(process.env.COCKPIT_STATE!, { recursive: true, force: true }); });
  const sh = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: root, encoding: "utf8" }).trim();
  sh("init", "-q", "-b", "main"); writeFileSync(join(root, "a.ts"), "one\ntwo\nthree\n"); sh("add", "."); sh("commit", "-qm", "a");
  const base = sh("rev-parse", "HEAD");
  writeFileSync(join(root, "a.ts"), "one\n2\nthree\n"); sh("commit", "-qam", "b");
  const review = { current: () => ({ mr: null, branch: "b", target: "main", returnTo: null }), threads: () => ({ list: null, error: null }) } as any;
  const raw = (line: number, claim: string) => ({ path: "a.ts", line, claim, when: "always", severity: "risk" });
  let verdicts = [{ n: 1, holds: true }, { n: 2, holds: false }], calls = 0, done = () => {};
  const call = (async (o: any) => { calls++; return { costUsd: 0, output: o.system.startsWith("You review") ? { findings: [raw(2, "real"), raw(3, "wrong"), { ...raw(1, "elsewhere"), path: "../x" }] } : { verdicts } }; }) as any;
  const f = createFindings(root, "t", createGit(root), review, async () => base, () => { if (!f.state().busy) done(); }, call);
  const run = () => new Promise<void>((ok) => { done = ok; f.start(); });
  await run();
  assert.equal(f.state().error, null);
  assert.deepEqual(f.state().list.map((x) => [x.claim, x.line, x.gone]), [["real", 2, false]]);
  assert.deepEqual([f.state().dropped, calls], [2, 2]);
  writeFileSync(join(root, "a.ts"), "zero\none\n2\nthree\n");
  assert.equal(f.state().list[0].line, 3);
  f.dismiss(f.state().list[0].id);
  assert.equal(f.state().list.length, 0);
  f.dismiss(null, true);
  assert.equal(f.state().list.length, 1);
  f.dismiss(f.state().list[0].id);
  writeFileSync(join(root, "a.ts"), "one\n2\nthree\n");
  verdicts = [{ n: 1, holds: false }];
  await run();
  assert.equal(f.state().list.length, 0);
});
