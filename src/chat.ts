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
// works. The page shows them in panes, stacked (one by default; split to add one below), each with
// tabs: the conversations open in it, one of them shown. A conversation is open in one tab at most.
// Showing another tab or closing one leaves its agent running, and the page gets a short list of
// them (working, waiting for you). An agent that finishes its turn out of sight, with nothing left
// running in the background, is put away (its process ends); its next message resumes its session.

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  createSdkMcpServer, deleteSession, getSessionMessages, listSessions, query, tool,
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
import { turnChecks } from "./chat-turn.ts";
import { createUsage } from "./chat-usage.ts";

export { IMAGE_TYPES, type Image, type Item } from "./chat-items.ts";
type Context = { used: number; max: number } | null;
// Every agent cockpit holds: the ones in tabs, and those working in none. `key` names it (a new
// conversation has no session yet). `pane`: the pane showing it, if one does; `tab`: the pane it has
// a tab in. `unread`: it finished while no pane showed it.
export type AgentInfo = { key: number; session: string | null; busy: boolean; asking: boolean; unread: boolean; preview: string; pane: number | null; tab: number | null };
// Each pane's tabs, in order, and the one it shows (agents' keys).
export type Tabs = { pane: number; keys: number[]; on: number }[];
// What a pane shows: its conversation, whole.
// A job the agent left running in the background (a shell command, a subagent), and since when.
export type Background = { id: string; description: string; type: string; since: string };
type PaneSnap = { pane: number; key: number; items: Item[]; busy: boolean; background: Background[]; model: string; models: string[]; context: Context; session: string | null };
type Event =
  | { type: "item"; pane: number; item: Item }
  | { type: "delta"; pane: number; id: string; text: string } // more text for a streamed reply
  | { type: "state"; pane: number; busy: boolean; background: Background[]; model: string; context: Context; session: string | null }
  | { type: "pane" } & PaneSnap // a pane now shows another conversation
  | { type: "panes"; ids: number[] } // panes split or closed, top to bottom
  | { type: "agents"; agents: AgentInfo[]; tabs: Tabs }
  | { type: "init"; panes: PaneSnap[]; agents: AgentInfo[]; tabs: Tabs };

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
function cockpitTools(terms: Terminals, review: () => Promise<string>) {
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
      "The merge request (or pull request) the owner is reviewing in cockpit, its diff command, and every discussion on it as the forge has it now: who commented, on which file and line (or on the whole request), what they said, the replies, and whether it is resolved. Use it when the owner asks about the review or about someone's comment.",
      {},
      async () => ({ content: [{ type: "text", text: await review() }] }),
      { annotations: { readOnlyHint: true } },
    )],
  });
}

// `workspace`: the workspace this project is viewed in, if any (workspace.ts). `review`: the review
// in progress and its discussions, as text (project-server.ts). `run`: Claude Code (tests give their own).
export function createChat(root: string, project: string, terms: Terminals, index: ReturnType<typeof createIndex>, onChecks?: () => void, workspace: () => Workspace | null = () => null,
  review: () => Promise<string> = async () => "No review in progress in cockpit.", run: typeof query = query) {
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
  const listeners = new Set<(e: Event) => void>();
  const emit = (e: Event) => { for (const l of listeners) l(e); };

  // ---- one agent: a conversation, and its Claude Code process while it works ----------------

  type Agent = ReturnType<typeof agent>;
  const agents: Agent[] = [];
  // The panes, top to bottom; ids stay with a pane while others are closed. `agent` is the tab shown.
  type Pane = { id: number; tabs: Agent[]; agent: Agent };
  const panes: Pane[] = [];
  let paneSeq = 0, keySeq = 0;
  const paneOf = (id: unknown) => panes.find((p) => p.id === Number(id)) ?? panes[0]; // none given: the top one
  const isShown = (a: Agent) => panes.some((p) => p.agent === a);
  const tabOf = (a: Agent) => panes.find((p) => p.tabs.includes(a));
  const snap = (p: Pane): PaneSnap => ({ pane: p.id, ...p.agent.snapshot() });
  const saveMeta = () => writeFileSync(metaFile, JSON.stringify({ sessions: panes.map((p) => p.agent.session), tabs: panes.map((p) => p.tabs.map((a) => a.session)), model }));
  const info = (): AgentInfo[] => agents.map((a) => ({
    key: a.key, session: a.session, busy: a.working, asking: a.asking(), unread: a.unread, preview: a.preview(),
    pane: panes.find((p) => p.agent === a)?.id ?? null, tab: tabOf(a)?.id ?? null,
  }));
  const tabs = (): Tabs => panes.map((p) => ({ pane: p.id, keys: p.tabs.map((a) => a.key), on: p.agent.key }));
  let lastInfo = "";
  const agentsChanged = () => {
    const e = { type: "agents" as const, agents: info(), tabs: tabs() }, j = JSON.stringify(e);
    if (j !== lastInfo) { lastInfo = j; emit(e); }
  };

  // `from`: what to show of a session cockpit didn't run (read from Claude Code's record).
  function agent(startSession: string | null, from: Item[] = []) {
    const key = ++keySeq;
    let session = startSession;
    let items: Item[] = from;
    let context: Context = null;
    if (session) {
      try { if (existsSync(fileOf(session))) ({ items, context } = { context: null, ...JSON.parse(readFileSync(fileOf(session), "utf8")) }); } catch {}
      // a question the server stopped on can't be answered any more
      items = items.map((x) => (x.kind === "ask" && x.status === "waiting" ? { ...x, status: "expired" } : x));
    }
    let busy = false, unread = false;
    let background: Background[] = []; // its live background jobs, as the session last listed them
    let q: Query | null = null;
    let box: ReturnType<typeof inbox> | null = null;
    let abort: AbortController | null = null;
    const waiting = new Map<string, (allow: boolean) => void>();
    let ws: Workspace | null = null; // the workspace its session started in
    let seq = 0; // for item ids made here (notes): two in the same millisecond must not collide
    const uid = (p: string) => `${p}-${Date.now()}-${++seq}`;

    const shown = () => isShown(self);
    // To each pane showing this conversation (usually one, none when it works out of sight).
    const toPanes = (e: { type: "item"; item: Item } | { type: "delta"; id: string; text: string } | { type: "state"; busy: boolean; background: Background[]; model: string; context: Context; session: string | null }) => {
      for (const p of panes) if (p.agent === self) emit({ ...e, pane: p.id } as Event);
    };
    let saveTimer: NodeJS.Timeout | null = null;
    const flush = () => {
      if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
      if (session) writeFileSync(fileOf(session), JSON.stringify({ items, context }));
      if (tabOf(self)) saveMeta();
    };
    const save = () => { if (!saveTimer) saveTimer = setTimeout(flush, 300); };
    const state = () => { toPanes({ type: "state", busy, background, model, context, session }); agentsChanged(); };
    const put = (item: Item) => {
      const i = items.findIndex((x) => x.id === item.id);
      if (i >= 0) items[i] = item; else items.push(item);
      toPanes({ type: "item", item });
      if (item.kind === "ask") agentsChanged();
      save();
    };
    const get = (id: string) => items.find((x) => x.id === id);
    const note = (text: string, more: Partial<Item> = {}) => put({ id: uid("note"), kind: "note", at: now(), text, ...more });
    const stream = streamItems(root, { put, get, delta: (id, text) => toPanes({ type: "delta", id, text }) });
    const turn = turnChecks({ root, project, index, workspace: () => ws, note, onChecks });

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
          cwd: root,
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
          systemPrompt: { type: "preset", preset: "claude_code", append: brief(root) + (ws ? "\n\n" + workspaceBrief(ws, COCKPIT) : "") },
          disallowedTools: ["AskUserQuestion"], // the agent asks in the chat instead
          mcpServers: { cockpit: cockpitTools(terms, review) },
          allowedTools: ["mcp__cockpit__terminals", "mcp__cockpit__review_threads"],
          ...(session ? { resume: session } : {}),
          canUseTool: async (tool, input, { signal, decisionReason }) => {
            const id = "ask-" + Math.random().toString(36).slice(2, 10);
            put({ id, kind: "ask", at: now(), tool, ...describe(root, tool, input), reason: decisionReason ?? null, status: "waiting" });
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
          if (session !== mm.session_id) { session = mm.session_id; state(); }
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
          if (!shown()) putAway(self);
          else void measure();
        }
      }
    }

    function stop() {
      for (const r of waiting.values()) r(false);
      abort?.abort();
      q = null; box = null; busy = false; background = [];
    }

    const self = {
      key,
      get session() { return session; },
      get busy() { return busy; },
      // Working, or has jobs running in the background: ending its process would end them.
      get working() { return busy || background.length > 0; },
      get unread() { return unread; },
      seen() { unread = false; },
      // A new conversation nothing was said in.
      get blank() { return !session && !items.length && !busy; },
      get q() { return q; },
      asking: () => items.some((x) => x.kind === "ask" && x.status === "waiting"),
      // Its first message, for the list of running agents (a new one isn't in Claude Code's list yet).
      preview: () => String(items.find((x) => x.kind === "user")?.text ?? "").slice(0, 200),
      snapshot: () => ({ key, items, busy, background, model, models: MODELS, context, session }),
      send(text: string, images: Image[], attached: Attached[] = []) {
        put({ id: uid("u"), kind: "user", at: now(), text, ...(images.length ? { thumbs: images.map((i) => i.thumb) } : {}), ...(attached.length ? { chips: attached.map((a) => a.label) } : {}) });
        if (!q) start();
        const content = images.length || attached.length
          ? [
              ...attached.map((a) => ({ type: "text" as const, text: attachedBlock(a) })),
              ...images.map((i) => ({ type: "image" as const, source: { type: "base64" as const, media_type: i.media, data: i.data } })),
              ...(text.trim() ? [{ type: "text" as const, text }] : []),
            ]
          : text;
        box!.push({ type: "user", message: { role: "user", content }, parent_tool_use_id: null } as SDKUserMessage);
        busy = true;
        state();
      },
      answer(id: string, allow: boolean) { const r = waiting.get(id); r?.(allow); return !!r; },
      async interrupt() { for (const r of waiting.values()) r(false); await q?.interrupt().catch(() => {}); },
      async setModel(m: string) { await q?.setModel(m).catch(() => {}); },
      stop, flush, estimate,
    };
    return self;
  }

  // An agent no pane shows any more: it keeps working if it is; idle, its process ends, and it is
  // forgotten unless it has a tab.
  function putAway(a: Agent) {
    if (isShown(a)) return;
    if (!a.working) {
      a.flush(); a.stop();
      const i = agents.indexOf(a);
      if (i >= 0 && !tabOf(a)) agents.splice(i, 1);
    }
    agentsChanged();
  }
  // Show `a` in a pane: its tab, else a new one beside the one shown (taking its place if that's a new
  // conversation left empty). The page gets its whole conversation there.
  function show(pane: Pane, a: Agent) {
    const was = pane.agent, opens = !pane.tabs.includes(a);
    if (opens) pane.tabs.splice(pane.tabs.indexOf(was) + 1, 0, a);
    if (opens && was.blank) pane.tabs.splice(pane.tabs.indexOf(was), 1);
    pane.agent = a;
    a.seen();
    if (!agents.includes(a)) agents.push(a);
    if (was !== a) putAway(was);
    saveMeta();
    emit({ type: "pane", ...snap(pane) });
    agentsChanged();
    void a.estimate();
  }

  const plan = createUsage(root, () => model, () => agents.find((a) => a.q)?.q ?? null);

  // The panes and tabs as they were left. `sessions` is what each pane showed; `tabs` came later.
  const opened: unknown[] = Array.isArray(meta.sessions) && meta.sessions.length ? meta.sessions.slice(0, MAX_PANES) : [meta.session];
  opened.forEach((s, n) => {
    const open = (x: unknown) => {
      if (typeof x !== "string" || !SESSION_ID.test(x) || agents.some((a) => a.session === x)) return null;
      const a = agent(x);
      agents.push(a);
      return a;
    };
    const list: unknown[] = Array.isArray(meta.tabs?.[n]) && meta.tabs[n].includes(s) ? meta.tabs[n] : [s];
    const its = list.map(open).filter((a) => a !== null);
    let on = its.find((a) => a.session === s);
    if (!on) { on = agent(null); agents.push(on); its.push(on); }
    panes.push({ id: ++paneSeq, tabs: its, agent: on });
    void on.estimate();
  });
  const panesChanged = () => { saveMeta(); emit({ type: "panes", ids: panes.map((p) => p.id) }); agentsChanged(); };

  return {
    snapshot: () => ({ panes: panes.map(snap), agents: info(), tabs: tabs() }),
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
      await Promise.all(panes.map((p) => p.agent.setModel(m)));
      saveMeta();
      for (const p of panes) { const { busy, background, context, session } = p.agent.snapshot(); emit({ type: "state", pane: p.id, busy, background, model, context, session }); }
    },
    usage: plan.usage,
    // The project's Claude Code sessions, newest first: cockpit's and ones run elsewhere. Each is
    // "Chat n", numbered in the order they were started (Claude Code's own titles are summaries),
    // with its first message as a preview, and whether its agent is working now. A number is given
    // once and kept (numbers.json): deleting a conversation leaves a gap, it doesn't renumber the others.
    async sessions() {
      const list = await listSessions({ dir: root, limit: 500 });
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
          busy: !!a?.working, asking: !!a?.asking(),
        };
      });
    },
    // Delete a past conversation: Claude Code's transcript and cockpit's copy. Not one open in a
    // tab, nor one whose agent is working.
    async remove(id: string) {
      const f = fileOf(id); // checks the id
      const a = agents.find((x) => x.session === id);
      if (a && tabOf(a)) throw new Error("that conversation is open: close its tab first");
      if (a?.working) throw new Error("its agent is working: stop it first");
      if (a) putAway(a);
      await deleteSession(id, { dir: root });
      rmSync(f, { force: true });
      delete numbers.of[id]; // its number stays used (numbers.last)
      writeFileSync(numbersFile, JSON.stringify(numbers));
    },
    // Open a conversation: the tab it has (in whichever pane), else a new one in this pane, with its
    // agent if one is running, else its record (the next message resumes it). Returns where.
    async open(pane: unknown, id: string) {
      fileOf(id); // checks the id
      const held = () => agents.find((x) => x.session === id);
      let a = held();
      if (!a) {
        const from = existsSync(fileOf(id)) ? [] : itemsFromTranscript(root, await getSessionMessages(id, { dir: root }));
        a = held() ?? agent(id, from); // opened by another click meanwhile
      }
      const p = tabOf(a) ?? paneOf(pane);
      if (p.agent !== a) show(p, a);
      return { pane: p.id };
    },
    // A fresh conversation in a new tab. The one left keeps working.
    reset(pane: unknown) { const p = paneOf(pane); if (!p.agent.blank) show(p, agent(null)); },
    // Show another of a pane's tabs.
    pick(pane: unknown, key: unknown) {
      const p = paneOf(pane), a = p.tabs.find((x) => x.key === Number(key));
      if (a && a !== p.agent) show(p, a);
    },
    // Close a tab: its conversation stays in the history, and keeps working if it is. The last one
    // closes its pane too, or leaves a new conversation in the only pane.
    closeTab(pane: unknown, key: unknown) {
      const p = paneOf(pane), a = p.tabs.find((x) => x.key === Number(key));
      if (!a) return;
      if (p.tabs.length === 1) {
        if (panes.length > 1) return this.closePane(p.id);
        if (a.blank) return;
        p.tabs.push(agent(null));
      }
      const i = p.tabs.indexOf(a);
      p.tabs.splice(i, 1);
      if (p.agent === a) { p.agent = p.tabs[Math.min(i, p.tabs.length - 1)]; show(p, p.agent); }
      putAway(a);
      saveMeta();
      agentsChanged();
    },
    // Split: a new pane below the others, on a fresh conversation.
    split() {
      if (panes.length >= MAX_PANES) throw new Error(`at most ${MAX_PANES} chats side by side`);
      const a = agent(null), p: Pane = { id: ++paneSeq, tabs: [a], agent: a };
      panes.push(p); agents.push(p.agent);
      emit({ type: "pane", ...snap(p) });
      panesChanged();
      return { pane: p.id };
    },
    // Close a pane (not the last one) and its tabs: the conversations stay in the history, and keep
    // working if they are.
    closePane(id: unknown) {
      const i = panes.findIndex((p) => p.id === Number(id));
      if (i < 0 || panes.length < 2) return;
      const [p] = panes.splice(i, 1);
      for (const a of p.tabs) putAway(a);
      panesChanged();
    },
    // The server is stopping: every agent's process goes with it.
    close() { for (const a of agents) { a.flush(); a.stop(); } },
  };
}
