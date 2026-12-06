// A screen of its own for the page in WebKitGTK (webkit-screen.py): a headless GNOME Shell at the
// scale asked for, in a D-Bus session and XDG folders of its own, so the owner's desktop, settings and
// files are left alone. Used by shot-webkit.ts (pictures) and audit.ts (what's off the pixel grid).
// Needs gnome-shell (46+), python3-gi with WebKitGTK 6 (gir1.2-webkit-6.0) and dbus-run-session.
//
// WebKit's own sandbox (bubblewrap) needs a user namespace; Ubuntu 24.04 gives one only to programs
// AppArmor has a profile for, so there WebKit can't start. Set WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS=1
// to run without it: the page loaded is cockpit's own, from a server of its own (headless.ts).

import { execFile, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

export type Scene = { name: string; query?: string; steps?: { js: string; wait?: number }[]; out?: string };
export type SceneResult = { name: string; out?: string; audit?: unknown; errors: string[] };
export type ScreenOptions = { url: string; scale: number; width?: number; height?: number; dark?: boolean; settle?: number; audit?: string; scenes: Scene[] };

// The owner's font rendering, copied into the screen's own settings.
const FONT_KEYS = ["font-antialiasing", "font-hinting", "font-rgba-order", "text-scaling-factor"];
async function ownerFonts() {
  const get = promisify(execFile), out: Record<string, string> = {};
  for (const k of FONT_KEYS) {
    try { out[k] = (await get("gsettings", ["get", "org.gnome.desktop.interface", k])).stdout.trim(); } catch { /* no GNOME settings: the defaults */ }
  }
  return out;
}

/** Runs the scenes on a screen of their own; resolves with each scene's picture, audit and errors. */
export async function runScreen(o: ScreenOptions): Promise<{ scale: number; scenes: SceneResult[]; errors: string[] }> {
  const tmp = mkdtempSync(join(tmpdir(), "cockpit-screen-"));
  // The Wayland socket's path must fit in 108 bytes: the runtime folder goes where sockets live.
  const uidRun = `/run/user/${process.getuid?.()}`;
  const run = mkdtempSync(join(existsSync(uidRun) ? uidRun : tmpdir(), "cockpit-screen."));
  for (const d of ["config", "data", "cache"]) mkdirSync(join(tmp, d));
  const cfg = { ...o, width: o.width ?? 1400, height: o.height ?? 900, fonts: await ownerFonts(), result: join(tmp, "result.json") };
  writeFileSync(join(tmp, "config.json"), JSON.stringify(cfg));
  try {
    const py = spawn("dbus-run-session", ["--", "python3", join(import.meta.dirname, "webkit-screen.py"), join(tmp, "config.json")], {
      env: {
        ...process.env, XDG_RUNTIME_DIR: run, XDG_CONFIG_HOME: join(tmp, "config"), XDG_DATA_HOME: join(tmp, "data"), XDG_CACHE_HOME: join(tmp, "cache"),
        // no FUSE mounts (gvfs, the document portal) in the throwaway runtime folder
        GIO_USE_VFS: "local", GVFS_DISABLE_FUSE: "1",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stderr = "";
    py.stdout.on("data", (b) => (stderr += b));
    py.stderr.on("data", (b) => (stderr += b));
    const status = await new Promise<number | null>((ok) => py.on("close", ok));
    if (!existsSync(cfg.result)) {
      const lines = stderr.split("\n").filter((l) => /webkit-screen|Error|error:|bwrap|Traceback|^\s+File /.test(l));
      const hint = /bwrap|dbus-proxy/.test(stderr) ? "\nWebKit's sandbox can't start here (no user namespace): see the top of src/screen.ts." : "";
      throw new Error(`the screen failed (${status}):\n${lines.slice(-12).join("\n")}${hint}`);
    }
    return JSON.parse(readFileSync(cfg.result, "utf8"));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
    try { rmSync(run, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* a service's leftover mount point: gone at logout */ }
  }
}
