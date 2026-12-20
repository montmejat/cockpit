// The page's settings (what it keeps in localStorage: folded folders, panel widths, where the chat
// is…), kept here too. The desktop app starts each server on a free port, a new one at every start,
// and the browser keeps localStorage per address, port included: after a restart the page would
// start from nothing. So the page gets them with its HTML (page() in project-server.ts) and sends
// each change back. One file for every project and workspace: the keys that are a project's own
// already carry its name.

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { STATE } from "./turns.ts";

const FILE = join(STATE, "page-settings.json");

export function loadSettings(): Record<string, string> {
  try { const s = JSON.parse(readFileSync(FILE, "utf8")); return s && typeof s === "object" && !Array.isArray(s) ? s : {}; } catch { return {}; }
}

// `changes`: a value to keep, or null to forget it. Only cockpit's own keys, of a sane size.
export function saveSettings(changes: unknown) {
  if (!changes || typeof changes !== "object" || Array.isArray(changes)) throw new Error("settings: an object of key → value");
  const s = loadSettings();
  for (const [k, v] of Object.entries(changes)) {
    if (!k.startsWith("cockpit-") || k.length > 200) continue;
    if (v === null) delete s[k];
    else if (typeof v === "string" && v.length <= 100_000) s[k] = v;
  }
  mkdirSync(STATE, { recursive: true });
  const tmp = `${FILE}.${process.pid}.tmp`; // whole or not at all: another project's server may write it too
  writeFileSync(tmp, JSON.stringify(s));
  renameSync(tmp, FILE);
}
