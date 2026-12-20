// The page's settings kept by the server, since the page's localStorage is lost with the port at
// every start of the desktop app.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.COCKPIT_STATE = mkdtempSync(join(tmpdir(), "cockpit-settings-state-"));
const { loadSettings, saveSettings } = await import("../src/page-settings.ts");

test("settings are kept, changed and forgotten; only cockpit's keys", () => {
  assert.deepEqual(loadSettings(), {});
  saveSettings({ "cockpit-chat-mid": "1", "cockpit-folders-x": "{\"@/\":false}", "other": "no" });
  assert.deepEqual(loadSettings(), { "cockpit-chat-mid": "1", "cockpit-folders-x": "{\"@/\":false}" });
  saveSettings({ "cockpit-chat-mid": "0", "cockpit-folders-x": null, "cockpit-n": 3 });
  assert.deepEqual(loadSettings(), { "cockpit-chat-mid": "0" });
  assert.throws(() => saveSettings(["cockpit-a"]));
});
