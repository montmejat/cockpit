// A throwaway server (headless.ts) must not touch a project's private .cockpit/ or its remote.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

test("with COCKPIT_PRIVATE=off nothing is saved, restored or synced", async (t) => {
  const tmp = mkdtempSync(join(tmpdir(), "cockpit-off-"));
  t.after(() => { rmSync(tmp, { recursive: true, force: true }); delete process.env.COCKPIT_PRIVATE; });
  execFileSync("git", ["init", "-q", tmp]);
  execFileSync("git", ["-C", tmp, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "x"]);
  process.env.COCKPIT_PRIVATE = "off";
  const { createPrivate } = await import("../src/private.ts");
  const p = createPrivate(tmp, () => {});
  await assert.rejects(p.enable({ create: false }), /off here/);
  assert.equal(p.state().mode, "off");
});

test("the headless server turns it off", () => {
  assert.match(readFileSync(resolve(import.meta.dirname, "../src/headless.ts"), "utf8"), /COCKPIT_PRIVATE: "off"/);
});
