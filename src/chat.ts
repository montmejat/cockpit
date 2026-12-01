// The agent chat: cockpit runs Claude Code itself (Claude Agent SDK, on the user's own Claude Code
// login), so a project needs no other session and no hooks installed.
//
// Conversations are Claude Code sessions, stored where Claude Code keeps them (~/.claude): the
// page lists the project's sessions, including ones started in a terminal, and any of them can be
// reopened and continued. Cockpit keeps its own view of each one (the items below) in
// out/<project>/chats/<session>.json; a session it didn't run is read from Claude Code's record.
//
// What the page gets is a list of items (chat-items.ts). The agent's turns are recorded and checked
// at their end by chat-turn.ts; its brief is chat-brief.ts; plan usage is chat-usage.ts.
//
// Several agents can work at once: each conversation has its own Claude Code process while it
// works. The page shows them in tabs, one shown at a time; a tab is one conversation, or several
// side by side when split (its panes, stacked, each one conversation). A conversation is open in one
// pane at most. Showing another tab or closing one leaves its agents running, and the page gets a
// short list of them (working, waiting for you). An agent that finishes its turn out of sight, with nothing left
// running in the background, is put away (its process ends); its next message resumes its session.
//
// An agent that starts a turn while another works in the owner's files gets its own copy of the
// project (copies.ts): its process runs there, and the chat offers to bring its changes in.

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  createSdkMcpServer, deleteSession, getSessionInfo, getSessionMessages, listSessions, query, tool,
  type Query, type SDKMessage, type SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type { createIndex } from "./codeindex.ts";
import type { HookInput } from "./recorder.ts";
import { COCKPIT, outDir } from "./turns.ts";
import type { Terminals } from "./term.ts";
import { workspaceBrief, type Workspace } from "./workspace.ts";
import { brief } from "./chat-brief.ts";
import { attachedBlock, describe, itemsFromTranscript, now, streamItems, type Attached, type Image, type Item } from "./chat-items.ts";
import { archProblems, turnChecks } from "./chat-turn.ts";
import { checksName, createCopies, type Copy, type CopyFile } from "./copies.ts";
import { detectLang } from "./indexer.ts";
import { createUsage } from "./chat-usage.ts";

export { IMAGE_TYPES, type Image, type Item } from "./chat-items.ts";
type Context = { used: number; max: number } | null;
// Every agent cockpit holds: the ones in tabs, and those working in none. `key` names it (a new
// conversation has no session yet). `pane`: the pane showing it, if the shown tab has it; `tab`:
// the tab it is in. `unread`: it finished while no pane showed it. `copy`: it has
// its own copy of the project.
export type AgentInfo = { key: number; session: string | null; busy: boolean; asking: boolean; unread: boolean; copy: boolean; preview: string; pane: number | null; tab: number | null };
// What a conversation's copy holds, for its pane. `clash`: files that clashed when last brought in.
// `doing`: an operation on it is under way.
export type CopyView = { id: string; status: "open" | "discarded"; files: CopyFile[]; clash: string[]; doing: string } | null;
// The tabs, in order: each one's panes, top to bottom, and the conversation each shows (agent's key).
export type Tabs = { id: number; panes: { pane: number; key: number }[] }[];
// What a pane shows: its conversation, whole.
// A job the agent left running in the background (a shell command, a subagent), and since when.
export type Background = { id: string; description: string; type: string; since: string };
type PaneSnap = { pane: number; key: number; items: Item[]; busy: boolean; background: Background[]; model: string; models: string[]; context: Context; session: string | null; copy: CopyView };
type Event =
  | { type: "item"; pane: number; item: Item }
  | { type: "delta"; pane: number; id: string; text: string } // more text for a streamed reply
  | { type: "state"; pane: number; busy: boolean; background: Background[]; model: string; context: Context; session: string | null; copy: CopyView }
  | { type: "pane" } & PaneSnap // a pane now shows another conversation
  | { type: "panes"; ids: number[] } // the shown tab's panes, top to bottom: split, closed, or another tab
  | { type: "agents"; agents: AgentInfo[]; tabs: Tabs; on: number }
  | { type: "init"; panes: PaneSnap[]; ids: number[]; agents: AgentInfo[]; tabs: Tabs; on: number };

const MAX_PANES = 4;
const EDITS = "Edit|Write|MultiEdit|NotebookEdit";
export const MODELS = ["haiku", "sonnet", "opus"];
// An Allow/Deny card left unanswered this long is denied, so a turn doesn't wait forever (the
// agent is told, and can ask again or go another way).
const ASK_TIMEOUT_MS = 15 * 60_000;
const DEFAULT_MODEL = "opus"; // until a model is picked in the chat; the pick is kept per project

// A queue the SDK reads the user's messages from; it stays open between turns.
function inbox() {
  const buf: SDKUserMessage[] = [];
  let wake: (() => void) | null = null;
  return {
    push(m: SDKUserMessage) { buf.push(m); wake?.(); wake = null; },
    async *[Symbol.asyncIterator]() {
      for (;;) {
        while (buf.length) yield buf.shift()!;
        await new Promise<void>((r) => (wake = r));
      }
    },
  };
}

// Tools cockpit gives the agent: read the owner's terminals, and the review in progress with its
// merge request's discussions.
function cockpitTools(terms: Terminals, review: (project?: string) => Promise<string>) {
  return createSdkMcpServer({
    name: "cockpit",
    tools: [tool(
      "terminals",
      "Read the owner's terminals in cockpit: for each one, the last commands they ran with exit codes and output (colors stripped), and what is running now. Use it when the owner refers to something they ran.",
      { terminal: z.string().optional().describe("one terminal id, like t1; all terminals when left out"), last: z.number().int().min(1).max(20).optional().describe("how many recent commands per terminal, default 3") },
      async ({ terminal, last }) => ({ content: [{ type: "text", text: terms.read(terminal, last ?? 3) }] }),
      { annotations: { readOnlyHint: true } },
    ), tool(
      "review_threads",
      "The merge request (or pull request) the owner is reviewing in cockpit, its diff command, and every discussion on it as the forge has it now: who commented, on which file and line (or on the whole request), what they said, the replies, and whether it is resolved. Use it when the owner asks about the review or about someone's comment. In a workspace the review can be in any of its projects.",
      { project: z.string().optional().describe("in a workspace, the project whose review to read (its name); every review open in the workspace when left out") },
      async ({ project }) => ({ content: [{ type: "text", text: await review(project) }] }),
      { annotations: { readOnlyHint: true } },
    )],
  });
}

// What the agent is told when it moves between the owner's files and a copy of them. Starts with
// "<", which the chat doesn't show (chat-items.ts).
export function placeNote(root: string, at: string, was: string, left: string) {
  return "<cockpit-place>\n" + (at !== root
    ? `You work in your own copy of the project from now on: ${at}. Another agent is working in the owner's files (${root}). The copy holds the owner's files as they are now. Where earlier messages name a path under ${root}, use the same path under ${at}. Don't commit, stash or make branches: the owner brings your files in.`
    : `Your copy of the project (${was}) is gone: ${left || "it isn't needed any more"}. You work in the owner's files now: ${root}. They are the same files: where earlier messages name a path under ${was}, use the same path under ${root}.`) + "\n</cockpit-place>";
}

// Why a tool call of an agent in a copy may not run: it names the owner's files, which the copy
// stands in for. Null when it doesn't.
export function outside(root: string, copy: string, input: any): string | null {
  const named = [input?.file_path, input?.notebook_path, input?.path, input?.command].filter((x) => typeof x === "string");
  const at = new RegExp(root.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(?![\\w-])(?!\\.[\\w-])");
  return named.some((x) => at.test(x)) ? `${root} is the owner's, and another agent is working there. You work in your own copy: use ${copy} in its place.` : null;
}

// `workspace`: the workspace this project is viewed in, if any (workspace.ts). `review`: the review
// in progress and its discussions, as text (project-server.ts). `run`: Claude Code (tests give their own).
export function createChat(root: string, project: string, terms: Terminals, index: ReturnType<typeof createIndex>, onChecks?: () => void, workspace: () => Workspace | null = () => null,
  review: (project?: string) => Promise<string> = async () => "No review in progress in cockpit.", run: typeof query = query) {
  const dir = join(outDir(project), "chats");
  mkdirSync(dir, { recursive: true });
  // Conversation ids are Claude Code's session UUIDs; anything else from the page is refused, so
  // an id can't name a file outside this folder.
  const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const fileOf = (id: string) => {
    if (!SESSION_ID.test(id)) throw new Error("not a conversation id");
    return join(dir, `${id}.json`);
  };
  // Which conversations the panes show, and the model picked, survive a restart.
  const metaFile = join(dir, "current.json");
  const legacy = join(outDir(project), "chat.json");
  if (existsSync(legacy) && !existsSync(metaFile)) { // cockpit's single conversation, before the list
    try {
      const old = JSON.parse(readFileSync(legacy, "utf8"));
      if (old.sessionId) writeFileSync(fileOf(old.sessionId), JSON.stringify({ items: old.items ?? [], context: null }));
      writeFileSync(metaFile, JSON.stringify({ sessions: [old.sessionId ?? null], model: old.model ?? DEFAULT_MODEL }));
      renameSync(legacy, legacy + ".old");
    } catch {}
  }
  const meta = (() => { try { return JSON.parse(readFileSync(metaFile, "utf8")); } catch { return {}; } })();
  // Each conversation's number ("Chat n"), given once; `last`: the highest ever given, so a
  // deleted conversation's number isn't given again.
  const numbersFile = join(dir, "numbers.json");
  const numbers: { last: number; of: Record<string, number> } = (() => {
    try { const v = JSON.parse(readFileSync(numbersFile, "utf8")); if (typeof v.last === "number" && v.of) return v; } catch {}
    return { last: 0, of: {} };
  })();
  let model: string = MODELS.includes(meta.model) ? meta.model : DEFAULT_MODEL;
  const copies = createCopies(root, project);
  // Conversations that began in a copy: once it is gone, Claude Code no longer lists them as the project's.
  const inCopiesFile = join(dir, "in-copies.json");
  const inCopies = new Set<string>((() => { try { return JSON.parse(readFileSync(inCopiesFile, "utf8")); } catch { return []; } })());
  const listeners = new Set<(e: Event) => void>();
  const emit = (e: Event) => { for (const l of listeners) l(e); };

  // ---- one agent: a conversation, and its Claude Code process while it works ----------------

  type Agent = ReturnType<typeof agent>;
  const agents: Agent[] = [];
  // The tabs, in order, and the one shown. A tab's panes are stacked top to bottom, each showing one
  // conversation; ids stay with a pane or a tab while others are closed.
  type Pane = { id: number; agent: Agent };
  type Tab = { id: number; panes: Pane[] };
  const tabList: Tab[] = [];
  let on: Tab;
  let paneSeq = 0, tabSeq = 0, keySeq = 0;
  const allPanes = () => tabList.flatMap((t) => t.panes);
  const paneOf = (id: unknown) => allPanes().find((p) => p.id === Number(id)) ?? on.panes[0]; // none given: the shown tab's top one
  const tabOfPane = (p: Pane) => tabList.find((t) => t.panes.includes(p))!;
  const isShown = (a: Agent) => on.panes.some((p) => p.agent === a);
  const tabOf = (a: Agent) => tabList.find((t) => t.panes.some((p) => p.agent === a));
  const snap = (p: Pane): PaneSnap => ({ pane: p.id, ...p.agent.snapshot() });
  const saveMeta = () => writeFileSync(metaFile, JSON.stringify({ layout: { tabs: tabList.map((t) => t.panes.map((p) => p.agent.session)), on: tabList.indexOf(on) }, model }));
  const info = (): AgentInfo[] => agents.map((a) => ({
    key: a.key, session: a.session, busy: a.working, asking: a.asking(), unread: a.unread, copy: a.hasCopy, preview: a.preview(),
    pane: on.panes.find((p) => p.agent === a)?.id ?? null, tab: tabOf(a)?.id ?? null,
  }));
  const tabs = (): Tabs => tabList.map((t) => ({ id: t.id, panes: t.panes.map((p) => ({ pane: p.id, key: p.agent.key })) }));
  let lastInfo = "";
  const agentsChanged = () => {
    const e = { type: "agents" as const, agents: info(), tabs: tabs(), on: on.id }, j = JSON.stringify(e);
    if (j !== lastInfo) { lastInfo = j; emit(e); }
  };

  // `from`: what to show of a session cockpit didn't run (read from Claude Code's record).
  function agent(startSession: string | null, from: Item[] = []) {
    const key = ++keySeq;
    let session = startSession;
    let items: Item[] = from;
    let context: Context = null;
    let left = ""; // what became of the last copy it worked in
    let told = root; // where the agent knows it works: told with the next message when that changed
    if (session) {
      try { if (existsSync(fileOf(session))) ({ items, context, left, told } = { context: null, left: "", told: root, ...JSON.parse(readFileSync(fileOf(session), "utf8")) }); } catch {}
      // a question the server stopped on can't be answered any more
      items = items.map((x) => (x.kind === "ask" && x.status === "waiting" ? { ...x, status: "expired" } : x));
    }
    let busy = false, unread = false;
    let background: Background[] = []; // its live background jobs, as the session last listed them
    let q: Query | null = null;
    let box: ReturnType<typeof inbox> | null = null;
    let abort: AbortController | null = null;
    let preparing: (() => void)[] | null = null; // messages waiting for its place to be ready
    const waiting = new Map<string, (allow: boolean) => void>();
    let ws: Workspace | null = null; // the workspace its session started in
    let seq = 0; // for item ids made here (notes): two in the same millisecond must not collide
    const uid = (p: string) => `${p}-${Date.now()}-${++seq}`;

    const shown = () => isShown(self);
    // To each pane showing this conversation (usually one, none when it works out of sight).
    const toPanes = (e: { type: "item"; item: Item } | { type: "delta"; id: string; text: string } | { type: "state"; busy: boolean; background: Background[]; model: string; context: Context; session: string | null; copy: CopyView }) => {
      for (const p of allPanes()) if (p.agent === self) emit({ ...e, pane: p.id } as Event);
    };
    let saveTimer: NodeJS.Timeout | null = null;
    const flush = () => {
      if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
      if (session) writeFileSync(fileOf(session), JSON.stringify({ items, context, left, told }));
      if (tabOf(self)) saveMeta();
    };
    const save = () => { if (!saveTimer) saveTimer = setTimeout(flush, 300); };
    const state = () => { toPanes({ type: "state", busy, background, model, context, session, copy: copyView() }); agentsChanged(); };
    const put = (item: Item) => {
      const i = items.findIndex((x) => x.id === item.id);
      if (i >= 0) items[i] = item; else items.push(item);
      toPanes({ type: "item", item });
      if (item.kind === "ask") agentsChanged();
      save();
    };
    const get = (id: string) => items.find((x) => x.id === id);
    const note = (text: string, more: Partial<Item> = {}) => put({ id: uid("note"), kind: "note", at: now(), text, ...more });
    const stream = streamItems(() => at, { put, get, delta: (id, text) => toPanes({ type: "delta", id, text }) });
    const turnIn = (c: Copy | null) => turnChecks(!c ? { root, project, index, workspace: () => ws, note, onChecks } : {
      root: c.dir, project: checksName(project, c.id), index, workspace: () => ws, note, onEdit: lookSoon,
      // Where indexing is quick; else it is checked at the next turn after the changes came in.
      archHere: async () => (["ts", "zig"].includes(detectLang(c.dir) ?? "") ? archProblems(c.dir, "", { COCKPIT_STATE: copyState(c) }) : []),
    });
    let turn = turnIn(null);

    // ---- its own copy of the project ----
    let copy: Copy | null = copies.of(session);
    let clash: string[] = [], doing = "";
    let at = root; // where its process runs
    let canceled = false; // stopped while its turn was being prepared
    let lookTimer: NodeJS.Timeout | null = null;
    const copyState = (c: Copy) => join(c.dir, "..", "state");
    const copyView = (): CopyView => (copy ? { id: copy.id, status: copy.status, files: copy.files, clash, doing } : doing ? { id: "", status: "open", files: [], clash: [], doing } : null);
    // What it changed so far, while it works.
    function lookSoon() {
      lookTimer ??= setTimeout(() => {
        lookTimer = null;
        const c = copy;
        if (c) copies.look(c).then(() => { if (copy === c) state(); }, () => {});
      }, 800);
    }
    // Where its next turn runs, when that isn't settled already: its copy, if it has one, or a new one
    // while another agent works in the owner's files. Null: where it is.
    function place(): Promise<void> | null {
      const other = agents.some((a) => a !== self && a.busy && a.at === root);
      // its background jobs run where it is, and would end with its process
      if (background.length && (at === root || copy?.live)) return null;
      if (!copy && !other && at === root) return null;
      if (copy?.status === "open" && copy.live && at === copy.dir) return null;
      return (async () => {
        if (copy?.status === "discarded") { const c = copy; copy = null; left = "its changes were thrown away"; await copies.remove(c); }
        if (copy) { doing = "opening its copy"; state(); await copies.revive(copy); }
        else if (other) {
          doing = "making a copy"; state();
          copy = await copies.create(session);
          note("Another agent is working in your files, so this one works in its own copy of the project. You can bring its changes in when it's done.");
        }
      })().catch((e) => {
        if (copy) throw e; // its work is in there: not in the owner's files behind its back
        note("Couldn't make it a copy of the project, so it works in your files, beside the other agent: " + String(e?.message ?? e));
      }).then(() => {
        const to = copy?.dir ?? root;
        if (q && at !== to) halt();
        if (at !== to) { at = to; turn = turnIn(copy); }
      }).finally(() => { doing = ""; });
    }
    // The end of its turn: a copy with nothing in it goes.
    async function settle() {
      const c = copy;
      if (!c || busy) return;
      try {
        const files = await copies.look(c);
        if (copy !== c || busy || background.length) return;
        if (!files.length) await letGo(c);
      } catch (e) { note("Couldn't read its copy: " + String((e as Error)?.message ?? e), { error: true }); }
      state();
    }
    // Its copy, deleted: its process ran there, and the next turn is in the owner's files.
    async function letGo(c: Copy, how = "it had no changes") {
      halt();
      left = how; save();
      copy = null; clash = []; at = root; turn = turnIn(null);
      await copies.remove(c);
    }
    async function onCopy(what: string, f: (c: Copy) => Promise<void>) {
      const c = copy;
      if (!c || doing) return;
      if (busy || background.length) throw new Error("its agent is still working");
      doing = what; state();
      try { await f(c); }
      catch (e) { note(String((e as Error)?.message ?? e), { error: true }); }
      finally { doing = ""; state(); }
    }

    // A conversation cockpit hasn't measured yet: its size from the last reply's token counts, out
    // of the window the model had then (from the session's own record, else the model's usual one).
    async function estimate() {
      const id = session;
      if (!id || context) return;
      try {
        const msgs = await getSessionMessages(id, { dir: root });
        for (let i = msgs.length - 1; i >= 0; i--) {
          const m = msgs[i].message as any;
          if (msgs[i].type !== "assistant" || !m?.usage || msgs[i].parent_tool_use_id) continue;
          const u = m.usage, used = (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.output_tokens ?? 0);
          const max = await plan.windowOf(m.model);
          if (session === id && !context && max) { context = { used, max }; save(); state(); }
          return;
        }
      } catch {}
    }
    // How full the conversation's context is, asked of the running session after each turn.
    async function measure() {
      try {
        const c = await q?.getContextUsage({ detail: "summary" });
        if (c) { context = { used: c.totalTokens, max: c.maxTokens }; save(); state(); }
      } catch {}
    }

    function start() {
      ws = workspace();
      box = inbox();
      abort = new AbortController();
      q = run({
        prompt: box,
        options: {
          cwd: at,
          model,
          permissionMode: "auto",
          includePartialMessages: true,
          abortController: abort,
          // Not "local": that is where cockpit's hooks for outside Claude Code sessions live.
          settingSources: ["user", "project"],
          // In a workspace (workspace.ts) the agent also reads and edits the other projects, and keeps the
          // workspace's SYSTEM.md; the brief says what each project is. Read when a conversation
          // starts, so a change to the workspace shows from the next one.
          ...(ws ? { additionalDirectories: [...ws.projects.filter((p) => !p.here).map((p) => p.path), ws.dir] } : {}),
          systemPrompt: { type: "preset", preset: "claude_code", append: brief(root, copy && at === copy.dir ? { dir: at, state: copyState(copy) } : undefined, ws) +(ws ? "\n\n" + workspaceBrief(ws, COCKPIT) : "") },
          disallowedTools: ["AskUserQuestion"], // the agent asks in the chat instead
          mcpServers: { cockpit: cockpitTools(terms, review) },
          allowedTools: ["mcp__cockpit__terminals", "mcp__cockpit__review_threads"],
          ...(session ? { resume: session } : {}),
          canUseTool: async (tool, input, { signal, decisionReason }) => {
            const id = "ask-" + Math.random().toString(36).slice(2, 10);
            put({ id, kind: "ask", at: now(), tool, ...describe(at, tool, input), reason: decisionReason ?? null, status: "waiting" });
            let expired = false;
            const allow = await new Promise<boolean>((res) => {
              signal.addEventListener("abort", () => res(false));
              const t = setTimeout(() => { expired = true; res(false); }, ASK_TIMEOUT_MS);
              signal.addEventListener("abort", () => clearTimeout(t));
              waiting.set(id, (a) => { clearTimeout(t); res(a); });
            });
            waiting.delete(id);
            put({ ...get(id)!, status: allow ? "allowed" : expired ? "expired" : "denied" });
            agentsChanged();
            return allow ? { behavior: "allow", updatedInput: input }
              : { behavior: "deny", message: expired ? `Nobody answered in cockpit within ${ASK_TIMEOUT_MS / 60_000} minutes, so it was declined. Ask in the chat if you still need it.` : "The owner declined this in cockpit." };
          },
          hooks: {
            UserPromptSubmit: [{ hooks: [async (i) => { turn.begin(i as HookInput); return {}; }] }],
            PreToolUse: [
              // In its copy, the owner's own files are out of bounds (earlier messages name them).
              { hooks: [async (i) => {
                const no = at !== root && outside(root, at, (i as HookInput).tool_input);
                return no ? { hookSpecificOutput: { hookEventName: "PreToolUse" as const, permissionDecision: "deny" as const, permissionDecisionReason: no } } : {};
              }] },
              { matcher: EDITS, hooks: [async (i) => { turn.beforeEdit(i as HookInput); return {}; }] },
              { matcher: "Bash", hooks: [async (i) => { await turn.beforeShell(i as HookInput); return {}; }] },
            ],
            PostToolUse: [
              { matcher: EDITS, hooks: [async (i) => { turn.afterEdit(i as HookInput); return {}; }] },
              { matcher: "Bash", hooks: [async (i) => { await turn.afterShell(i as HookInput); return {}; }] },
            ],
            PostToolUseFailure: [{ matcher: "Bash", hooks: [async (i) => { await turn.afterShell(i as HookInput); return {}; }] }],
            Stop: [{ hooks: [async (i) => { const reason = await turn.end(i as HookInput); return reason ? { decision: "block", reason } : {}; }] }],
          },
        },
      });
      const mine = q;
      pump(mine).catch((e) => { if (q === mine) note("The agent stopped: " + String(e?.message ?? e), { error: true }); })
        .finally(() => { if (q === mine) { q = null; box = null; busy = false; background = []; state(); } });
    }

    async function pump(cur: Query) {
      for await (const m of cur as AsyncIterable<SDKMessage>) {
        if (cur !== q) return; // stopped
        const mm = m as any;
        if (mm.type === "system" && mm.subtype === "init") {
          if (session !== mm.session_id) {
            session = mm.session_id;
            if (copy) copies.setSession(copy, mm.session_id);
            if (at !== root) { inCopies.add(mm.session_id); writeFileSync(inCopiesFile, JSON.stringify([...inCopies])); }
            state();
          }
          save();
          continue;
        }
        if (mm.type === "rate_limit_event") { plan.forget(); continue; } // read it fresh next time
        // The whole list of live background jobs, each time it changes (housekeeping ones left out).
        if (mm.type === "system" && mm.subtype === "background_tasks_changed") {
          const since = new Map(background.map((b) => [b.id, b.since]));
          background = (mm.tasks ?? []).filter((t: any) => !t.ambient)
            .map((t: any) => ({ id: t.task_id, description: t.description, type: t.task_type, since: since.get(t.task_id) ?? now() }));
          state();
          continue;
        }
        if (mm.parent_tool_use_id && mm.type !== "user" && mm.type !== "assistant") continue;
        // A background job that ended wakes the agent by itself: it works again, with no message sent.
        if (!busy && !mm.parent_tool_use_id && (mm.type === "stream_event" || mm.type === "assistant")) { busy = true; state(); }
        if (stream(mm)) continue;
        if (mm.type === "result") {
          busy = false;
          unread = !shown();
          put({ id: "done-" + mm.uuid, kind: "done", at: now(), ms: mm.duration_ms, turns: mm.num_turns, error: mm.subtype !== "success" ? mm.subtype : null });
          state();
          plan.forget();
          // Done while you look elsewhere: put away (its next message resumes the session). Not while
          // it has jobs in the background: they'd die with it, and their end wakes it for another reply.
          const measured = shown() ? measure() : Promise.resolve();
          if (copy) void measured.then(settle).then(() => putAway(self)); // settling may end its process
          else putAway(self);
        }
      }
    }

    // Its process ends (the next message starts another, on the same session).
    function halt() { abort?.abort(); q = null; box = null; background = []; }
    function stop() {
      for (const r of waiting.values()) r(false);
      halt();
      busy = false;
    }

    const self = {
      key,
      get session() { return session; },
      get busy() { return busy; },
      // Working, or has jobs running in the background: ending its process would end them.
      get working() { return busy || background.length > 0; },
      get unread() { return unread; },
      get at() { return at; },
      get hasCopy() { return copy?.status === "open" && copy.files.length > 0 || at !== root; },
      copyId: () => copy?.id ?? null,
      seen() { unread = false; },
      // A new conversation nothing was said in.
      get blank() { return !session && !items.length && !busy; },
      get q() { return q; },
      asking: () => items.some((x) => x.kind === "ask" && x.status === "waiting"),
      // Its first message, for the list of running agents (a new one isn't in Claude Code's list yet).
      preview: () => String(items.find((x) => x.kind === "user")?.text ?? "").slice(0, 200),
      snapshot: () => ({ key, items, busy, background, model, models: MODELS, context, session, copy: copyView() }),
      send(text: string, images: Image[], attached: Attached[] = []) {
        put({ id: uid("u"), kind: "user", at: now(), text, ...(images.length ? { thumbs: images.map((i) => i.thumb) } : {}), ...(attached.length ? { chips: attached.map((a) => a.label) } : {}) });
        const push = () => {
          // Where it works moved since its last message. Said in a message, since a resumed session keeps
          // to what it was told before (a new one has it from the brief).
          const moved = told !== at && session ? placeNote(root, at, told, left) : null;
          if (told !== at) { told = at; save(); }
          const content = moved || images.length || attached.length
            ? [
                ...(moved ? [{ type: "text" as const, text: moved }] : []),
                ...attached.map((a) => ({ type: "text" as const, text: attachedBlock(a) })),
                ...images.map((i) => ({ type: "image" as const, source: { type: "base64" as const, media_type: i.media, data: i.data } })),
                ...(text.trim() ? [{ type: "text" as const, text }] : []),
              ]
            : text;
          if (!q) start();
          box!.push({ type: "user", message: { role: "user", content }, parent_tool_use_id: null } as SDKUserMessage);
        };
        if (preparing) { preparing.push(push); return; } // after the message its place is being prepared for
        const ready = busy ? null : place();
        busy = true;
        state();
        if (!ready) return push();
        const wait = preparing = [push];
        canceled = false;
        ready.then(() => { if (canceled) throw null; for (const f of wait) f(); })
          .catch((e) => { busy = false; if (e) note(String(e?.message ?? e), { error: true }); })
          .finally(() => { preparing = null; state(); if (!busy) void settle(); });
      },
      // Its changes, into the owner's files. All of them, or none if some clash.
      bring: () => onCopy("bringing in", async (c) => {
        const r = await copies.bring(c);
        clash = r.clash;
        if (clash.length) return note(r.unresolved
          ? `Not brought in: ${clash.join(", ")} still ${clash.length > 1 ? "have" : "has"} conflict markers.`
          : `Not brought in: your files changed in the same places (${clash.join(", ")}). Nothing of yours was touched.`, { error: true });
        await letGo(c, "its changes are in the owner's files now");
        note(`Brought in: ${r.files.length} file${r.files.length === 1 ? "" : "s"}, not committed.`, r.files.length ? { detail: r.files.map((f) => `${f.st} ${f.path}`).join("\n") } : {});
      }),
      discard: () => onCopy("discarding", async (c) => { halt(); at = root; turn = turnIn(null); clash = []; await copies.discard(c); }),
      undo: () => onCopy("restoring", (c) => copies.undo(c)),
      // The owner's changes merged into its copy, then the agent is asked to sort out what clashes.
      async fix() {
        let files: string[] | null = null;
        await onCopy("merging your changes", async (c) => { files = await copies.merge(c); clash = []; });
        const f = files as string[] | null;
        if (f) self.send(f.length
          ? `My files changed in the same places as yours. I merged mine into your copy; these clash: ${f.join(", ")}. Most have conflict markers (a file one of us deleted doesn't). Resolve each one so that both changes keep their intent, remove the markers, then check that it works.`
          : "I merged my latest changes into your copy. Check that your work still fits with them.", []);
      },
      // Its tab closed: the folder goes, its work stays with the conversation.
      async park() { if (copy?.live && !busy && !background.length) { const c = copy; halt(); at = root; await copies.park(c).catch((e) => console.error("copy " + c.id + ": " + e)); } },
      copy: () => copy,
      answer(id: string, allow: boolean) { const r = waiting.get(id); r?.(allow); return !!r; },
      async interrupt() { canceled = true; for (const r of waiting.values()) r(false); await q?.interrupt().catch(() => {}); },
      async setModel(m: string) { await q?.setModel(m).catch(() => {}); },
      stop, flush, estimate,
    };
    return self;
  }

  // An agent the shown tab doesn't show: it keeps working if it is; idle, its process ends, and it is
  // forgotten unless a tab has it.
  function putAway(a: Agent) {
    if (isShown(a)) return;
    if (!a.working) {
      a.flush(); a.stop();
      const i = agents.indexOf(a);
      if (!tabOf(a)) { if (i >= 0) agents.splice(i, 1); void a.park(); }
    }
    agentsChanged();
  }
  // Show `a` in a pane instead of what it showed. The page gets its whole conversation there.
  function show(pane: Pane, a: Agent) {
    const was = pane.agent;
    pane.agent = a;
    if (isShown(a)) a.seen();
    if (!agents.includes(a)) agents.push(a);
    if (was !== a) putAway(was);
    saveMeta();
    emit({ type: "pane", ...snap(pane) });
    agentsChanged();
    void a.estimate();
  }
  // Show another tab: its conversations are seen; the ones left keep working, or rest.
  function activate(t: Tab) {
    if (t === on) return;
    const was = on;
    on = t;
    for (const p of t.panes) p.agent.seen();
    for (const p of was.panes) putAway(p.agent);
    panesChanged();
  }
  // A new tab, right after the shown one, on `a`; it is shown.
  function newTab(a: Agent) {
    const p: Pane = { id: ++paneSeq, agent: a }, t: Tab = { id: ++tabSeq, panes: [p] };
    tabList.splice(on ? tabList.indexOf(on) + 1 : tabList.length, 0, t);
    if (!agents.includes(a)) agents.push(a);
    emit({ type: "pane", ...snap(p) });
    if (on) activate(t); else on = t;
    void a.estimate();
    return p;
  }
  const blankTab = (t: Tab) => t.panes.length === 1 && t.panes[0].agent.blank;

  const plan = createUsage(root, () => model, () => agents.find((a) => a.q)?.q ?? null);

  // The tabs as they were left (`layout`). Before, cockpit kept panes with tabs of their own
  // (`sessions`: what each pane showed, `tabs`: each pane's tabs): those panes make the first tab,
  // their other conversations a tab each.
  const take = (x: unknown) => {
    if (typeof x !== "string" || !SESSION_ID.test(x) || agents.some((a) => a.session === x)) return null;
    const a = agent(x);
    agents.push(a);
    return a;
  };
  const fresh = () => { const a = agent(null); agents.push(a); return a; };
  const saved: unknown[][] = Array.isArray(meta.layout?.tabs) ? meta.layout.tabs.filter(Array.isArray) : (() => {
    const shownOld: unknown[] = Array.isArray(meta.sessions) && meta.sessions.length ? meta.sessions : [meta.session];
    const rest = shownOld.flatMap((s, n) => (Array.isArray(meta.tabs?.[n]) ? meta.tabs[n].filter((x: unknown) => x !== s) : []));
    return [shownOld, ...rest.map((x: unknown) => [x])];
  })();
  for (const list of saved) {
    const ps = list.slice(0, MAX_PANES).map((x) => ({ id: ++paneSeq, agent: take(x) ?? fresh() }))
      .filter((p, i, all) => !p.agent.blank || all.length === 1 || i === 0);
    if (ps.length && !(ps.length === 1 && ps[0].agent.blank && tabList.length)) tabList.push({ id: ++tabSeq, panes: ps });
  }
  if (!tabList.length) tabList.push({ id: ++tabSeq, panes: [{ id: ++paneSeq, agent: fresh() }] });
  on = tabList[Math.min(Math.max(0, Number(meta.layout?.on) || 0), tabList.length - 1)];
  for (const p of allPanes()) void p.agent.estimate();
  for (const a of [...agents]) if (!tabOf(a)) agents.splice(agents.indexOf(a), 1);
  void copies.sweep(new Set(agents.flatMap((a) => a.session ?? []))).catch((e) => console.error("copies: " + e));
  function panesChanged() { saveMeta(); emit({ type: "panes", ids: on.panes.map((p) => p.id) }); agentsChanged(); }

  return {
    snapshot: () => ({ panes: allPanes().map(snap), ids: on.panes.map((p) => p.id), agents: info(), tabs: tabs(), on: on.id }),
    subscribe(l: (e: Event) => void) { listeners.add(l); return () => { listeners.delete(l); }; },
    // A message to the open conversation, with images pasted into it (sent to Claude as image
    // blocks before the text; the chat keeps only small previews of them).
    send(pane: unknown, text: string, images: Image[] = [], attached: Attached[] = []) {
      if (!text.trim() && !images.length && !attached.length) return;
      paneOf(pane).agent.send(text, images, attached);
    },
    // An Allow/Deny card: whichever agent asked.
    answer(id: string, allow: boolean) { for (const a of agents) if (a.answer(id, allow)) return; },
    async stop(pane: unknown) { await paneOf(pane).agent.interrupt(); },
    // The model is the project's: every pane's agent switches.
    async setModel(m: string) {
      if (!MODELS.includes(m)) return;
      model = m;
      await Promise.all(allPanes().map((p) => p.agent.setModel(m)));
      saveMeta();
      for (const p of allPanes()) { const { busy, background, context, session, copy } = p.agent.snapshot(); emit({ type: "state", pane: p.id, busy, background, model, context, session, copy }); }
    },
    usage: plan.usage,
    // The project's Claude Code sessions, newest first: cockpit's and ones run elsewhere. Each is
    // "Chat n", numbered in the order they were started (Claude Code's own titles are summaries),
    // with its first message as a preview, and whether its agent is working now. A number is given
    // once and kept (numbers.json): deleting a conversation leaves a gap, it doesn't renumber the others.
    async sessions() {
      const list = await listSessions({ dir: root, limit: 500 });
      const listed = new Set(list.map((s) => s.sessionId));
      for (const id of inCopies) if (!listed.has(id)) { const s = await getSessionInfo(id).catch(() => undefined); if (s) list.push(s); }
      list.sort((a, b) => b.lastModified - a.lastModified);
      const born = (s: (typeof list)[number]) => s.createdAt ?? s.lastModified;
      let added = false;
      for (const s of [...list].sort((a, b) => born(a) - born(b)))
        if (!(s.sessionId in numbers.of)) { numbers.of[s.sessionId] = ++numbers.last; added = true; }
      if (added) writeFileSync(numbersFile, JSON.stringify(numbers));
      return list.slice(0, 80).map((s) => {
        const a = agents.find((x) => x.session === s.sessionId), n = numbers.of[s.sessionId];
        return {
          id: s.sessionId, n, title: `Chat ${n}`,
          preview: s.firstPrompt || s.summary || "", at: s.lastModified,
          branch: s.gitBranch ?? null, here: SESSION_ID.test(s.sessionId) && existsSync(fileOf(s.sessionId)),
          busy: !!a?.working, asking: !!a?.asking(), copy: a ? a.hasCopy : copies.of(s.sessionId)?.status === "open",
        };
      });
    },
    // Delete a past conversation: Claude Code's transcript and cockpit's copy. Not one open in a
    // pane, nor one whose agent is working.
    async remove(id: string) {
      const f = fileOf(id); // checks the id
      const a = agents.find((x) => x.session === id);
      if (a && tabOf(a)) throw new Error("that conversation is open: close it first");
      if (a?.working) throw new Error("its agent is working: stop it first");
      if (a) putAway(a);
      for (const c of copies.list()) if (c.session === id) await copies.remove(c);
      if (inCopies.delete(id)) writeFileSync(inCopiesFile, JSON.stringify([...inCopies]));
      await deleteSession(id).catch(() => deleteSession(id, { dir: root }));
      rmSync(f, { force: true });
      delete numbers.of[id]; // its number stays used (numbers.last)
      writeFileSync(numbersFile, JSON.stringify(numbers));
    },
    // Open a conversation: the tab that has it, else in this pane if that one is a new conversation
    // left empty, else in a new tab; with its agent if one is running, else its record (the next
    // message resumes it). Returns the pane showing it.
    async open(pane: unknown, id: string) {
      fileOf(id); // checks the id
      const held = () => agents.find((x) => x.session === id);
      let a = held();
      if (!a) {
        const from = existsSync(fileOf(id)) ? [] : itemsFromTranscript(root, await getSessionMessages(id, inCopies.has(id) ? {} : { dir: root }));
        a = held() ?? agent(id, from); // opened by another click meanwhile
      }
      const t = tabOf(a);
      if (t) { activate(t); return { pane: t.panes.find((p) => p.agent === a)!.id }; }
      const p = paneOf(pane);
      if (p.agent.blank && !p.agent.working) { show(p, a); activate(tabOfPane(p)); return { pane: p.id }; }
      return { pane: newTab(a).id };
    },
    // A fresh conversation in a new tab (not a second one while the shown tab is just that). The
    // ones left keep working.
    reset() { if (!blankTab(on)) newTab(agent(null)); return { pane: on.panes[0].id }; },
    // Show another tab.
    pick(id: unknown) { const t = tabList.find((x) => x.id === Number(id)); if (t) activate(t); },
    // Close a tab and its panes: their conversations stay in the history, and keep working if they
    // are. The last one leaves a new conversation.
    closeTab(id: unknown) {
      const t = tabList.find((x) => x.id === Number(id));
      if (!t || (tabList.length === 1 && blankTab(t))) return;
      if (tabList.length === 1) newTab(agent(null));
      const i = tabList.indexOf(t);
      if (on === t) activate(tabList[i + 1] ?? tabList[i - 1]);
      tabList.splice(tabList.indexOf(t), 1);
      for (const p of t.panes) putAway(p.agent);
      panesChanged();
    },
    // A conversation's copy of the project: what to do with its changes, and one file's.
    async copy(pane: unknown, what: unknown) {
      const a = paneOf(pane).agent;
      if (what === "bring") await a.bring();
      else if (what === "discard") await a.discard();
      else if (what === "undo") await a.undo();
      else if (what === "fix") await a.fix();
      else throw new Error("what to do with the copy?");
    },
    async copyDiff(id: string, path: string) {
      const c = copies.list().find((x) => x.id === id);
      return c ? { path, patch: await copies.diff(c, path), note: "no changes" } : { path, patch: "", note: "That copy is gone: its changes were brought in, or discarded." };
    },
    // Split: a new pane under this one, in its tab, on a fresh conversation.
    split(pane: unknown) {
      const at = paneOf(pane), t = tabOfPane(at);
      if (t.panes.length >= MAX_PANES) throw new Error(`at most ${MAX_PANES} chats side by side`);
      const a = agent(null), p: Pane = { id: ++paneSeq, agent: a };
      t.panes.splice(t.panes.indexOf(at) + 1, 0, p); agents.push(a);
      emit({ type: "pane", ...snap(p) });
      if (t !== on) activate(t); else panesChanged();
      return { pane: p.id };
    },
    // Close a pane: its conversation stays in the history, and keeps working if it is. A tab's last
    // pane closes the tab.
    closePane(id: unknown) {
      const p = allPanes().find((x) => x.id === Number(id));
      if (!p) return;
      const t = tabOfPane(p);
      if (t.panes.length === 1) return this.closeTab(t.id);
      t.panes.splice(t.panes.indexOf(p), 1);
      putAway(p.agent);
      panesChanged();
    },
    // The server is stopping: every agent's process goes with it.
    close() { for (const a of agents) { a.flush(); a.stop(); } },
  };
}
