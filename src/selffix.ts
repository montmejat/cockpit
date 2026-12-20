// Fix cockpit from cockpit (cockpit dev only). In any window the owner draws around what looks
// wrong, right on the app, and says why in a line; an agent working in cockpit's own checkout gets
// it, in a chat that floats over the same window (web/src/components/SelfFix.svelte), fixes it, looks
// at it the way the owner sees it, and commits it to master once they say it's good, so CI releases it.
//
// A fix takes a few rounds: the next marks go into the same conversation (kept on disk, so a
// restart or a reload doesn't lose it) until the owner starts a new fix.

import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { release, type as osType } from "node:os";
import { join } from "node:path";
import { COCKPIT, STATE } from "./turns.ts";
import type { Image } from "./chat-items.ts";

const real = (p: string) => { try { return realpathSync(p); } catch { return p; } };
export const HOME = real(COCKPIT);
export const selfFixOn = (release: boolean) => !release && existsSync(join(HOME, ".git"));
export const isHome = (root: string) => real(root) === HOME;

// What the owner marked: their words, the window's picture with the marks on it (when the desktop
// app can take it), and for each mark what the page has under it, so the agent finds the code.
export interface Mark { box: { x: number; y: number; w: number; h: number }; elements: string[] }
export interface Report {
  note: string; image?: Image | null; marks: Mark[]; fresh?: boolean; // fresh: a new fix, not another round
  view: { project: string; width: number; height: number; scale: number; agent: string; tab: string };
}

function distro() {
  try { return /^PRETTY_NAME="?([^"\n]*)/m.exec(readFileSync("/etc/os-release", "utf8"))?.[1] ?? ""; } catch { return ""; }
}

/** What the agent is told: the whole brief for a new fix; for another round, only what's new. */
export function message(r: Report, again: boolean) {
  const px = (n: number) => Math.round(n);
  const marks = r.marks.map((m, i) =>
    `${i + 1}. around x=${px(m.box.x)} y=${px(m.box.y)}, ${px(m.box.w)}×${px(m.box.h)} CSS px; under it:\n${m.elements.map((e) => "   - " + e).join("\n")}`).join("\n");
  const pic = r.image ? "red marks on the screenshot attached" : "no screenshot: the desktop app running is older than this; marks below";
  const said = [``, `> ${r.note.trim() || "(no words: the marks say it)"}`, ``,
    `Where: a window on ${r.view.project}, ${r.view.tab ? `the ${r.view.tab} tab open, ` : ""}${r.view.width}×${r.view.height} CSS px at scale ${r.view.scale}, ${distro() || osType()} (${release()}), ${r.view.agent}.`,
    ...(marks ? [``, `What the page has under each mark (tag.classes "text"):`, marks] : [])];
  if (again) return [`Another round: the owner drew again (${pic}) and said:`, ...said, ``,
    `Same as before: fix, look at it in WebKitGTK, checks, then two lines; commit and push once they say it's good.`].join("\n");
  return [
    `The owner drew around something wrong in cockpit's own page (${pic}) and said:`, ...said, ``,
    `Fix it in this checkout (cockpit itself; the owner runs it as cockpit dev: they see your change after "reload page", or "restart cockpit" for server code). Then:`,
    `- Look at it the way the owner sees it before saying it's done: \`npm run -s shot:webkit -- <a project dir> --scale ${r.view.scale} --out /tmp/fix.png\` renders the page in WebKitGTK, the desktop app's engine (steps: --js "…" --wait ms), and read the picture. Firefox (npm run shot) is not enough: it drew things fine that WebKitGTK broke. Check every place and state the change shows up in, not only the marked one.`,
    `- Run the guardrails' checks (.cockpit/guardrails.json) that cover what you changed, and npm run -s build.`,
    `- Tell the owner in two lines what was wrong and what you changed, and ask if it's good. It often takes a few rounds: they answer here, or draw again (it comes into this conversation).`,
    `- When they say it's good, commit what you changed (only that: other uncommitted work in the checkout isn't yours) and push to master: CI tags a release when master passes, so the installed cockpit gets it too.`,
  ].join("\n");
}

type ChatLike = {
  reset(): { pane: number };
  open(pane: unknown, id: string): Promise<{ pane: number }>;
  send(pane: unknown, text: string, images?: Image[]): void;
  snapshot(): { panes: { pane: number; session: string | null }[] };
};

// The fix under way: its conversation, kept on disk (shared by every window of this machine). A
// day without a new round, and the next one starts a new fix.
const DIR = join(STATE, "self-fix"), FIX = join(DIR, "fix.json"), STALE = 24 * 3600_000;
export function currentFix(): string | null {
  try { const f = JSON.parse(readFileSync(FIX, "utf8")); return f.session && Date.now() - f.at < STALE ? f.session : null; } catch { return null; }
}
const keepFix = (session: string) => { mkdirSync(DIR, { recursive: true }); writeFileSync(FIX, JSON.stringify({ session, at: Date.now() })); };
/** The owner starts a new fix: the next marks start a new conversation. */
export const forgetFix = () => rmSync(FIX, { force: true });

/** Sends what the owner drew to the chat on the checkout: into the fix under way, or a new one. Returns the pane showing it. */
export async function sendReport(chat: ChatLike, r: Report): Promise<{ pane: number }> {
  if (typeof r?.note !== "string" || !Array.isArray(r.marks) || (!r.note.trim() && !r.marks.length)) throw new Error("expected a note or marks");
  const report = { ...r, note: r.note.slice(0, 4000), marks: r.marks.slice(0, 20) };
  const images = r.image ? [r.image] : [];
  const session = r.fresh ? null : currentFix();
  const at = session ? await chat.open(undefined, session).catch(() => null) : null;
  if (at) { chat.send(at.pane, message(report, true), images); keepFix(session!); return at; }
  const { pane } = chat.reset();
  chat.send(pane, message(report, false), images);
  // its session comes once its agent starts: then it's the fix under way
  let n = 0;
  const t = setInterval(() => {
    const s = chat.snapshot().panes.find((p) => p.pane === pane)?.session;
    if (s) keepFix(s);
    if (s || ++n > 120) clearInterval(t);
  }, 1000);
  t.unref();
  return { pane };
}
