// The cockpit server for one project: serves the page (web/, built with Vite) and its data, runs
// the agent chat and the terminals, and pushes what changes as it changes. Started by serve.ts;
// in a workspace window, one per project behind the workspace's host (workspace-host.ts), with
// --workspace <its folder> so the page and the chat know the other projects.
//   npm run serve -- <project dir> [--port 4173] [--host 127.0.0.1]
// --host 0.0.0.0 makes it reachable from other machines on the network. Either way only a page
// opened with the server's token gets in (auth.ts): the link it prints, or the desktop app.

import { execFile, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, watch, writeFileSync, type FSWatcher } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { hostname } from "node:os";
import { basename, dirname, extname, join, resolve, sep } from "node:path";
import { WebSocketServer } from "ws";
import { ARCH_DIR, checkArch, loadArch } from "./arch.ts";
import { createChat, IMAGE_TYPES } from "./chat.ts";
import { createIndex } from "./codeindex.ts";
import { itemKey } from "./skeleton.ts";
import { COCKPIT, outDir, turnsDir } from "./turns.ts";
import { VERSION } from "./version.ts";
import { installUpdate, update, watchUpdates } from "./update.ts";
import { createTerminals } from "./term.ts";
import { createAsk } from "./ask.ts";
import { createReview, threadsText } from "./review.ts";
import { createTracker } from "./mrs.ts";
import { groupMrs, topicMrsOf } from "./mrtopics.ts";
import { createPrivate } from "./private.ts";
import { createWorkspace, isWorkspace, listWorkspaces, loadWorkspace } from "./workspace.ts";
import { createGit } from "./git.ts";
import { createFindings } from "./findings.ts";
import { loadSettings, saveSettings } from "./page-settings.ts";
import { createAuth } from "./auth.ts";
import { listPatch, type ListPatch } from "./listpatch.ts";
import { detectLang } from "./indexer.ts";
import { asset, events, gatedServer, json, post, q, WEB, wsEvents, type Handler, type Subscribe } from "./http.ts";
import { muxSocket } from "./live-mux.ts";
import { search } from "./search.ts";
import { createLsp } from "./lsp.ts";
import { itemsIn, testsOf } from "./tests-of.ts";
import { createReviewState } from "./review-state.ts";
import type { Peer } from "./workspace-servers.ts";
import { liveTurn } from "./live-turn.ts";
import { agentDocs } from "./agent-docs.ts";
import { isTrusted, lastResults, loadGuardrails, runChecks, runningChecks, trust } from "./guardrails.ts";
import { forgetFix, HOME, isHome, selfFixOn, sendReport } from "./selffix.ts";

const args = process.argv.slice(2);
const opt = (n: string) => (args.includes(`--${n}`) ? args[args.indexOf(`--${n}`) + 1] : undefined);
const dir = args.find((a, i) => !a.startsWith("--") && !args[i - 1]?.startsWith("--"));
if (!dir) {
  console.error("usage: npm run serve -- <project dir> [--port 4173] [--host 127.0.0.1]");
  process.exit(1);
}
const opened = resolve(dir), root = opened;
// The workspace this project is shown in (workspace.ts), as it is now (its file can change: a
// project added); none when the project is opened alone.
const wsDir = opt("workspace") ? resolve(opt("workspace")!) : null;
const workspace = () => (wsDir ? loadWorkspace(wsDir, root) : null);
// The workspace's other project servers (workspace-servers.ts), with their tokens: kept out of the
// environment the terminals and the agent inherit.
const peers: Peer[] = (() => { try { return JSON.parse(process.env.COCKPIT_PEERS || "[]"); } catch { return []; } })();
delete process.env.COCKPIT_PEERS;
const name = opt("name") ?? basename(root);
const index = createIndex(root, name); // the code index (rust-analyzer or scip-clang), rebuilt when code changes
const terms = createTerminals(root, name); // shells in the bottom drawer, readable by the agent
const ask = createAsk(root); // the terminal's ask line: words → a command
const review = createReview(root, name, () => changed()); // reviewing a merge request against its target
const tracker = createTracker(root); // the open merge requests and where each stands (mrs.ts)
const chat = createChat(root, name, terms, index, () => changed(), workspace, reviewForAgent); // the agent, run by cockpit itself
// cockpit dev: the chat on cockpit's own checkout, for fixing cockpit from this window (selffix.ts);
// made when first asked for. This project's own when it is the checkout.
let fixChatMade: typeof chat | null = null;
const fixChat = () => (fixChatMade ??= isHome(root) ? chat : createChat(HOME, "cockpit", terms, createIndex(HOME, "cockpit")));
const lsp = createLsp(root); // language servers for the editor
// Started by a workspace's host: go when it goes.
if (process.env.COCKPIT_CHILD) { process.stdin.resume(); process.stdin.on("close", () => process.exit(0)); }
// .cockpit/ kept out of the project's git, following its branches, synced between your machines
const priv = createPrivate(root, () => changed());

const git = createGit(root);
const reviewing = createReviewState(root, git, review, priv);
const reviewBase = reviewing.base;
const findings = createFindings(root, name, git, review, reviewBase, () => changed()); // what the agent finds in the review
// The review in progress here and its merge request's discussions, fetched fresh, for the agent.
const NO_REVIEW = "No review in progress in cockpit.";
async function ownReview() {
  const r = review.current();
  if (!r) return NO_REVIEW;
  const base = await reviewBase();
  const where = wsDir ? ` in project ${name} (${root})` : "";
  const what = `${r.branch} against ${r.target}` + (base ? `; its diff: git -C ${root} diff ${base}` : "");
  if (!r.mr) return `The owner is reviewing ${what}${where}, picked by hand: no merge request, so no discussions.`;
  await review.refreshThreads();
  const t = review.threads(), head = await git.read("rev-parse", "HEAD");
  return `The owner is reviewing ${r.mr.ref} "${r.mr.title}" by ${r.mr.author} (${r.mr.url})${where}: ${what}.\n\n` +
    (t.list ? threadsText(t.list, head) : `Its discussions couldn't be fetched: ${t.error ?? "unknown error"}`);
}
// The same from another project's server of the workspace.
async function peerReview(p: Peer) {
  try {
    const r = await fetch(`http://127.0.0.1:${p.port}/api/review/agent`, { headers: { cookie: `cockpit-${p.port}=${p.token}` }, signal: AbortSignal.timeout(60_000) });
    return r.ok ? await r.text() : `Project ${p.name}'s review couldn't be read (HTTP ${r.status}).`;
  } catch (e: any) { return `Project ${p.name}'s review couldn't be read: ${e?.message ?? e}`; }
}
// For the agent's review_threads tool: one project's review, or every review open in the workspace
// (it may be in any project, not only the one the chat runs from).
async function reviewForAgent(project?: string) {
  if (project && project !== name) {
    const p = peers.find((x) => x.name === project);
    return p ? peerReview(p) : `No project ${project} in this workspace; its projects: ${[name, ...peers.map((x) => x.name)].join(", ")}.`;
  }
  if (project || !peers.length) return ownReview();
  const all = (await Promise.all([ownReview(), ...peers.map(peerReview)])).filter((t) => t !== NO_REVIEW);
  return all.length ? all.join("\n\n---\n\n") : "No review in progress in cockpit, in any project of the workspace.";
}
const port = Number(opt("port") ?? 4173), host = opt("host") ?? "127.0.0.1";
// The desktop app hands its token over; else one kept per project, so a page left open keeps
// working when the server restarts.
function savedToken() {
  const f = join(outDir(name), "token");
  try { return readFileSync(f, "utf8").trim(); } catch {}
  const t = randomBytes(24).toString("base64url");
  mkdirSync(outDir(name), { recursive: true });
  writeFileSync(f, t + "\n", { mode: 0o600 });
  chmodSync(f, 0o600);
  return t;
}
const auth = createAuth(port, host, process.env.COCKPIT_TOKEN || savedToken());
delete process.env.COCKPIT_TOKEN; // not passed on to the terminals and agents started from here

// ---- files ---------------------------------------------------------------

// .cockpit/ is listed even when it is kept out of git (private.ts).
const listFiles = () => git.files(ARCH_DIR);
// Tracked or untracked, not ignored: in the live list, else asked again (a file just created).
async function isProjectFile(path: unknown): Promise<boolean> {
  if (typeof path !== "string" || !resolve(root, path).startsWith(root + sep)) return false;
  return current.files.includes(path) || (await listFiles()).includes(path);
}

async function readSource(path: string, inReview = false) {
  const base = inReview ? await reviewBase() : null;
  const known = await isProjectFile(path);
  // Deleted by the review: what it was at the base, shown read-only as removed lines.
  if (base && !known && (await git.read("cat-file", "-t", `${base}:${path}`)) === "blob") {
    const old = await git.read("show", `${base}:${path}`);
    const deleted = old.length > 1 << 20 || old.includes("\u0000") ? undefined : old;
    return { path, text: null, note: `deleted in this review${deleted == null ? " (binary or larger than 1 MB)" : ""}`, deleted, hunks: [] };
  }
  if (!known) throw new Error("not a project file");
  const full = resolve(root, path);
  if (statSync(full).size > 1 << 20) return { path, text: null, note: "file larger than 1 MB", hunks: [] };
  const text = readFileSync(full, "utf8");
  if (text.includes("\u0000")) return { path, text: null, note: "binary file", hunks: [] };
  const st = (await git.status()).find((s) => s.path === path);
  const hash = hashOf(text); // what the editor saves against
  if (base) return { path, text, hash, hunks: await git.hunks(path, st?.x === "?", base) };
  return { path, text, hash, hunks: st ? await git.hunks(path, st.x === "?") : [] };
}
const hashOf = (text: string) => createHash("sha1").update(text).digest("hex");

// Saving from the editor. Only a project file, only inside the project (a symlink pointing out is
// refused), and only if the file is still what the editor loaded (`hash`): when an agent changed it
// meanwhile, the save is refused with the file as it is now, and the page asks you what to keep.
// `force` overwrites anyway.
async function saveSource(path: string, text: string, hash: string, force = false) {
  if (typeof path !== "string" || typeof text !== "string") throw new Error("expected path and text");
  if (!(await isProjectFile(path))) throw new Error("not a project file");
  const full = resolve(root, path);
  if (!realpathSync(full).startsWith(realpathSync(root) + sep)) throw new Error("outside the project");
  const now = readFileSync(full, "utf8");
  if (!force && hashOf(now) !== hash) return { conflict: true, text: now, hash: hashOf(now) };
  writeFileSync(full, text);
  return { ok: true, hash: hashOf(text) };
}

// ---- what is changing ----------------------------------------------------

// Nothing gets written when an agent dies, so look again now and then while one shows as working.
setInterval(() => { if (current?.live) changed(); }, 60_000).unref();

// Where you placed the boxes of each diagram: { diagramId: { nodeId: {x, y} } }. Kept in the
// project, so the arrangement travels with the repo.
const dlayoutPath = join(root, ARCH_DIR, "layout.json");
const readDLayout = () => { try { return existsSync(dlayoutPath) ? JSON.parse(readFileSync(dlayoutPath, "utf8")) : {}; } catch { return {}; } };

// Everything the page shows, as named parts: the page gets the whole thing once, then only the
// parts that changed.
// The workspace this project is shown in (workspace.ts), if any.
// Is cockpit itself older than its code? `restart`: its server files changed since it started
// (only a restart runs them); `page`: when the page was last built (the page compares it with
// the one it loaded, and asks for a reload).
const startedAt = Date.now();
function freshness() {
  const mtime = (f: string) => { try { return statSync(f).mtimeMs; } catch { return 0; } };
  let restart: string[] = [];
  try { restart = readdirSync(join(COCKPIT, "src")).filter((f) => f.endsWith(".ts") && mtime(join(COCKPIT, "src", f)) > startedAt); } catch {}
  return { restart, page: Math.round(mtime(join(WEB, "index.html"))), ...VERSION, update: update() };
}

function workspaceState() {
  const w = workspace();
  return w && { name: w.name, dir: w.dir, system: existsSync(w.system) ? w.system : null, projects: w.projects };
}

// Guardrails (src/guardrails.ts): the project's checks and rules, each check's last result, and
// what agents read and CI enforces (src/agent-docs.ts). Off when the project has none: nothing is set up for it.
function guardrailsState(files: string[]) {
  const { g, problems } = loadGuardrails(root);
  const told = agentDocs(root, files);
  if (!g && !problems.length) return { on: false as const, told };
  return { on: true as const, checks: g?.checks ?? [], rules: g?.rules ?? [], problems, results: lastResults(name), running: runningChecks(name), told, trusted: !g || isTrusted(root, g) };
}

// Git is asked side by side, off the server's thread.
async function state() {
  const sk = index.current();
  const loaded = loadArch(root), arch = loaded.arch;
  const [status, files, head] = await Promise.all([git.status(), listFiles(), git.head()]);
  const [lines, review] = await Promise.all([git.changedLines(status), reviewing.state(sk, status, arch?.diagrams ?? [], findings)]);
  const changedItems = itemsIn(sk, lines);
  // When each changed file was last written: the page reloads an open file when this moves.
  const fileRevs: Record<string, number> = {};
  for (const f of Object.keys(lines)) try { fileRevs[f] = Math.round(statSync(join(root, f)).mtimeMs); } catch { fileRevs[f] = 0; }
  return {
    project: name,
    diagrams: arch?.diagrams ?? [],
    problems: sk.modules.length ? checkArch(loaded, sk) : loaded.problems,
    modules: sk.modules.map((m) => ({ id: m.id, file: m.file, items: m.items.filter((i) => !i.test).map((i) => ({ key: itemKey(m.id, i), line: i.line, end: i.end })) })),
    layout: readDLayout(),
    live: liveTurn(root, name),
    files,
    status, changedFiles: Object.keys(lines), changedItems, fileRevs,
    git: head,
    lines: sk.modules.reduce((s, m) => s + m.lines, 0),
    features: arch?.features ?? [],
    tests: testsOf(root, sk, files),
    summary: arch?.summary ?? "",
    code: detectLang(root) !== null, // false: nothing to describe in .cockpit/ (a folder of configs, docs)
    review,
    workspace: workspaceState(),
    guardrails: guardrailsState(files),
    private: priv.state(),
    cockpit: freshness(),
  };
}
type State = Awaited<ReturnType<typeof state>>;

// ---- live: watch the project, push the parts that changed ----------------------------

priv.tick();
let current: State = await state();
let currentJson: Record<string, string> = Object.fromEntries(Object.entries(current).map(([k, v]) => [k, JSON.stringify(v)]));
const pages = new Set<(e: unknown) => void>();

const unitKey = (u: State["tests"]["unit"][number]) => u.module + "\0" + u.file;
// One at a time, in order: a call while one runs queues one more (calls meanwhile share it), so
// what a route changed is in the state its answer waits for.
let chain: Promise<void> = Promise.resolve(), queued: Promise<void> | null = null;
function recompute(): Promise<void> {
  if (queued) return queued;
  const p: Promise<void> = chain.then(() => { queued = null; return recomputeNow(); }).catch((e) => console.error("state:", e));
  return (chain = queued = p);
}
async function recomputeNow() {
  const next = await state(), patch: Record<string, unknown> = {}, lists: Record<string, ListPatch> = {};
  for (const [k, v] of Object.entries(next)) {
    const j = JSON.stringify(v);
    if (currentJson[k] === j) continue;
    currentJson[k] = j;
    if (k === "modules") lists.modules = listPatch(current.modules, next.modules, (m) => m.id);
    else if (k === "tests") {
      lists["tests.unit"] = listPatch(current.tests.unit, next.tests.unit, unitKey);
      lists["tests.integration"] = listPatch(current.tests.integration, next.tests.integration, (t) => t.file);
    } else patch[k] = v;
  }
  current = next;
  if (Object.keys(patch).length || Object.keys(lists).length) for (const send of pages) send({ type: "patch", patch, lists });
}

// One watcher per folder that holds project files (not ignored ones, so never target/), plus
// git's HEAD, index and branches, the folder where agent turns are recorded, and cockpit's own
// page and code.
const watchers = new Map<string, FSWatcher>();
let debounce: NodeJS.Timeout | null = null;
function changed(code = false) {
  if (code) void index.refresh();
  if (debounce) clearTimeout(debounce);
  debounce = setTimeout(() => { debounce = null; try { priv.tick(); } catch (e) { console.error("private:", e); } void recompute().then(syncWatchers); }, 150);
}
function syncWatchers() {
  const want = new Map<string, (f: string) => void>();
  const project = (f: string) => changed(index.affects(f));
  for (const f of current.files) want.set(dirname(join(root, f)), project);
  want.set(root, project);
  want.set(join(root, ARCH_DIR), project);
  want.set(join(root, ARCH_DIR, "diagrams"), project);
  const gitDir = join(root, ".git");
  want.set(gitDir, (f) => { if (["HEAD", "index", "packed-refs", "ORIG_HEAD", "MERGE_HEAD"].includes(f)) changed(); });
  want.set(join(gitDir, "refs"), () => changed());
  mkdirSync(turnsDir(name), { recursive: true });
  want.set(turnsDir(name), () => changed());
  // cockpit itself: its page rebuilt, or its server code changed, so the page offers "reload page"
  // or "restart cockpit" right away (freshness()), not at the next 20 s look
  want.set(WEB, (f) => { if (f === "index.html") changed(); });
  want.set(join(COCKPIT, "src"), (f) => { if (f.endsWith(".ts")) changed(); });
  for (const [d, w] of watchers) if (!want.has(d)) { w.close(); watchers.delete(d); }
  for (const [d, fn] of want) {
    if (watchers.has(d) || !existsSync(d)) continue;
    try {
      const w = watch(d, { recursive: d === join(gitDir, "refs") }, (_e, f) => fn(String(f ?? "")));
      w.on("error", () => { w.close(); watchers.delete(d); });
      watchers.set(d, w);
    } catch {}
  }
}
syncWatchers();
index.onChange(() => changed());
void index.refresh();
setInterval(() => changed(), 20_000); // in case a watcher missed something
watchUpdates(() => changed()); // a newer release of cockpit (update.ts)

// ---- page ----------------------------------------------------------------

function page() {
  const file = join(WEB, "index.html");
  if (!existsSync(file)) return `<!doctype html><meta charset=utf-8><body style="font:14px monospace;padding:30px">The page isn't built yet: run <b>npm run build</b> in ${COCKPIT}.`;
  const boot = { ...current, workspace: workspaceState(), root, terminals: terms.list(), desktop: desktopLook(), settings: loadSettings() }; // the workspace as it is now: a project was just added
  return readFileSync(file, "utf8")
    .replace("<title>cockpit</title>", `<title>${(wsDir ? `${name} · ${basename(wsDir)}` : name).replace(/[<&]/g, "")} · cockpit</title>`)
    .replace("<!--boot-->", `<script>window.INIT = ${JSON.stringify(boot).replace(/</g, "\\u003c")};</script>`);
}

// ---- routes --------------------------------------------------------------

// The desktop's look, so the page can match the apps around it (GNOME): the accent color and
// which window buttons go where. Read once at start, without waiting on it; null fields when it
// isn't GNOME (or before gsettings has answered).
let look: { accent: string | null; buttons: string | null } = { accent: null, buttons: null };
{
  const get = (schema: string, key: string) => new Promise<string | null>((done) =>
    execFile("gsettings", ["get", schema, key], { encoding: "utf8", timeout: 2000 }, (err, out) => done(err ? null : out.trim().replace(/^'|'$/g, ""))));
  void Promise.all([get("org.gnome.desktop.interface", "accent-color"), get("org.gnome.desktop.wm.preferences", "button-layout")]).then(([accent, buttons]) => { look = { accent, buttons }; });
}
function desktopLook() {
  return look;
}

// The live streams, as server-sent events or (what the page uses) WebSockets on the same path.
const streams: Record<string, () => [unknown, Subscribe]> = {
  "/api/events": () => [{ type: "full", state: current }, (send) => { pages.add(send); return () => pages.delete(send); }],
  "/api/chat/events": () => [{ type: "init", ...chat.snapshot() }, chat.subscribe],
  ...(selfFixOn(VERSION.release) ? { "/api/selffix/chat/events": (): [unknown, Subscribe] => [{ type: "init", ...fixChat().snapshot() }, fixChat().subscribe] } : {}),
};

// A chat's routes under `p` (the project's, and in cockpit dev the one on cockpit's checkout).
function chatRoutes(p: string, the: () => typeof chat): Record<string, Handler> {
  return {
    [`GET ${p}/events`]: (req, res) => events(req, res, ...streams[`${p}/events`]()),
    [`GET ${p}/sessions`]: async (_req, res) => json(res, await the().sessions()),
    [`GET ${p}/usage`]: async (_req, res) => json(res, await the().usage()),
    // `pane`: which chat pane (none: the top one).
    // `attached`: context sent along ({ label, text }, e.g. a terminal command and its output).
    [`POST ${p}/send`]: post(({ pane, text, images = [], attached = [] }) => {
      if (typeof text !== "string") throw new Error("expected text");
      if (!Array.isArray(images) || !images.every((i) => i && IMAGE_TYPES.includes(i.media) && typeof i.data === "string" && typeof i.thumb === "string")) throw new Error("images: expected { media, data, thumb } (png, jpeg, gif or webp)");
      if (!Array.isArray(attached) || !attached.every((a) => a && typeof a.label === "string" && typeof a.text === "string")) throw new Error("attached: expected { label, text }");
      the().send(pane, text, images, attached.map((a) => ({ label: a.label.slice(0, 200), text: a.text.slice(0, 60_000) })));
    }),
    [`POST ${p}/answer`]: post(({ id, allow }) => the().answer(String(id), !!allow)),
    [`POST ${p}/stop`]: post(({ pane }) => the().stop(pane)),
    [`POST ${p}/model`]: post(({ model }) => the().setModel(String(model))),
    [`POST ${p}/new`]: post(() => the().reset()),
    [`POST ${p}/open`]: post(({ pane, id }) => the().open(pane, String(id))),
    [`POST ${p}/tab`]: post(({ tab }) => the().pick(tab)),
    [`POST ${p}/tab/close`]: post(({ tab }) => the().closeTab(tab)),
    // a conversation's own copy of the project: bring, discard, undo, fix (src/copies.ts)
    [`POST ${p}/copy`]: post(({ pane, what }) => the().copy(pane, what)),
    [`GET ${p}/copy/diff`]: async (_req, res, url) => json(res, await the().copyDiff(q(url, "id"), q(url, "path"))),
    [`POST ${p}/split`]: post(({ pane }) => the().split(pane)),
    [`POST ${p}/close`]: post(({ pane }) => the().closePane(pane)),
    [`POST ${p}/delete`]: post(({ id }) => the().remove(String(id))),
  };
}

const routes: Record<string, Handler> = {
  "GET /": (_req, res) => res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(page()),
  "GET /api/events": (req, res) => events(req, res, ...streams["/api/events"]()),
  "GET /api/state": (_req, res) => json(res, current),
  // The desktop app's recent projects (it writes them: desktop/src/main.rs), for "Open Folder".
  "GET /api/recent": (_req, res) => {
    const f = join(process.env.XDG_CONFIG_HOME || join(process.env.HOME ?? "", ".config"), "cockpit", "recent-projects");
    let paths: string[] = [];
    try { paths = readFileSync(f, "utf8").split("\n").filter((p) => p && p !== opened && existsSync(p)); } catch {}
    json(res, paths.slice(0, 10).map((path) => ({ path, name: path.split("/").pop(), workspace: isWorkspace(path) })));
  },
  "GET /api/file": async (_req, res, url) => { try { json(res, await readSource(q(url, "path"), q(url, "review") === "1")); } catch (e) { json(res, { error: String(e) }, 400); } },
  "GET /api/git/graph": async (_req, res) => json(res, await git.graph()),
  "GET /api/git/numstat": async (_req, res) => json(res, await git.numstat()),
  // Run the guardrails' checks now (all, or `ids`); the results arrive with the live state.
  "POST /api/guardrails/run": post(({ ids }) => {
    const { g } = loadGuardrails(root);
    if (!g) return { error: "no .cockpit/guardrails.json" };
    if (!isTrusted(root, g)) return { error: "these checks aren't trusted yet" };
    void runChecks(root, name, g, Array.isArray(ids) ? ids : undefined, () => changed());
    return { ok: true };
  }),
  // Trust the checks as they are now (`key`: the commands the page showed, so a change since isn't
  // trusted unseen), then run them.
  "POST /api/guardrails/trust": post(async ({ runs }) => {
    const { g } = loadGuardrails(root);
    if (!g) return { error: "no .cockpit/guardrails.json" };
    if (JSON.stringify(g.checks.map((c) => c.run)) !== JSON.stringify(runs)) throw new Error("the checks changed meanwhile: look at them again");
    trust(root, g);
    await recompute();
    void runChecks(root, name, g, undefined, () => changed());
  }),
  "POST /api/git/stage": post(async ({ paths }) => { await git.stage(paths, true); await recompute(); }),
  "POST /api/git/unstage": post(async ({ paths }) => { await git.stage(paths, false); await recompute(); }),
  "POST /api/git/discard": post(async ({ paths }) => { await git.discard(paths); await recompute(); }),
  "POST /api/git/switch": post(async (body) => { const r = await git.switchTo(body ?? {}); await recompute(); return r; }),
  "POST /api/git/commit": post(async ({ message }) => { const r = await git.commit(message); await recompute(); return r; }),
  "POST /api/git/fetch": post(async () => { await git.fetch(); await recompute(); }),
  "POST /api/git/pull": post(async () => { await git.pull(); await recompute(); }),
  "GET /api/git/diff": async (_req, res, url) => json(res, await git.fileDiff(q(url, "path"), q(url, "staged") === "1")),
  "GET /api/git/commit": async (_req, res, url) => { try { json(res, await git.commitPatch(q(url, "sha"))); } catch (e: any) { json(res, { error: e.message }, 400); } },
  // A web link (from the chat, say) in your browser: the desktop app's window can't open one itself.
  // Workspaces (workspace.ts): yours, and a new one from what this window shows. Adding a project
  // to the open one is the host's (workspace-host.ts): it starts that project's server.
  "GET /api/workspaces": (_req, res) => json(res, listWorkspaces()),
  "POST /api/workspaces/create": post(({ name: n }) => ({ dir: createWorkspace(String(n ?? "").trim(), workspace()?.projects.map((p) => p.path) ?? [root]) })),
  "GET /api/search": async (_req, res, url) => json(res, await search(root, q(url, "q"), q(url, "case") === "1", q(url, "regex") === "1")),
  "POST /api/file/save": post(({ path, text, hash, force }) => saveSource(path, text, hash, !!force)),
  "POST /api/open-url": post(({ url }) => {
    if (typeof url !== "string" || !/^https?:\/\//.test(url)) throw new Error("expected an http(s) link");
    const [cmd, ...args] = process.platform === "darwin" ? ["open"] : process.platform === "win32" ? ["cmd", "/c", "start", ""] : ["xdg-open"];
    spawn(cmd, [...args, url], { detached: true, stdio: "ignore" }).on("error", () => {}).unref();
  }),
  "POST /api/diagram-layout": post(({ id, positions }) => {
    if (typeof id !== "string" || (positions !== null && typeof positions !== "object")) throw new Error("expected {id, positions}");
    const all = readDLayout();
    if (positions) all[id] = positions; else delete all[id];
    mkdirSync(join(root, ARCH_DIR), { recursive: true });
    writeFileSync(dlayoutPath, JSON.stringify(all, null, 1) + "\n");
  }),

  // review mode
  "GET /api/review/mrs": async (_req, res) => json(res, await review.mergeRequests()),
  // This project's review for a sibling's agent (reviewForAgent): never asks the siblings in turn.
  "GET /api/review/agent": async (_req, res) => { res.writeHead(200, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" }).end(await ownReview()); },
  "GET /api/mrs": async (_req, res, url) => json(res, await tracker.get(q(url, "fresh") === "1")),
  // the workspace's open MRs grouped by topic, by an agent (mrtopics.ts): the page sends them, from every project
  "POST /api/mrs/topics": post((body) => groupMrs(topicMrsOf(body))),
  "GET /api/git/mr": async (_req, res, url) => { const h = await git.head(); json(res, h.branch ? await review.branchMr(h.branch + "@" + h.head, q(url, "fresh") === "1") : { mr: null }); },
  "GET /api/review/branches": async (_req, res) => json(res, await review.branches()),
  "POST /api/review/start": post(async (body) => { findings.stop(); const r = await review.start(body ?? {}); await recompute(); return r; }),
  // .cockpit/ kept private and synced (private.ts)
  "POST /api/private/enable": post(async (body) => {
    const remote = typeof body?.remote === "string" && body.remote.trim() ? body.remote.trim() : undefined;
    await priv.enable({ create: true, remote }); await recompute();
  }),
  "POST /api/private/disable": post(async () => { priv.disable(); await recompute(); }),
  "POST /api/private/sync": post(async () => { await priv.sync(); await recompute(); }),
  "POST /api/cockpit/update": post(() => installUpdate(() => changed())),
  "POST /api/review/stop": post(async ({ back }) => { findings.stop(); await review.stop(!!back); await recompute(); }),
  "POST /api/review/threads": post(async () => { await review.refreshThreads(); await recompute(); return review.threads().error ? { error: review.threads().error } : {}; }),

  // the page's settings, kept across restarts (page-settings.ts)
  "POST /api/settings": post((body) => { saveSettings(body); }),

  // what the agent finds in it (findings.ts): run, stop, dismiss one (`back`: undo the last)
  "POST /api/review/findings": post(async ({ stop }) => { if (stop) findings.stop(); else findings.start(); await recompute(); }),
  "POST /api/review/findings/dismiss": post(async ({ id, back }) => { findings.dismiss(typeof id === "string" ? id : null, !!back); await recompute(); }),

  // the agent chat
  ...chatRoutes("/api/chat", () => chat),
  // cockpit dev: the chat on cockpit's own checkout, floating over the window, and what the owner
  // drew around on the page, sent to it (selffix.ts)
  ...(selfFixOn(VERSION.release) ? {
    ...chatRoutes("/api/selffix/chat", fixChat),
    "POST /api/selffix/send": post((body) => {
      if (body?.image && (!IMAGE_TYPES.includes(body.image.media) || typeof body.image.data !== "string" || typeof body.image.thumb !== "string")) throw new Error("image: expected { media, data, thumb }");
      return sendReport(fixChat(), body);
    }),
    "POST /api/selffix/new": post(() => { forgetFix(); return fixChat().reset(); }),
  } : {}),

  // terminals
  "GET /api/term/list": (_req, res) => json(res, terms.list()),
  // `project`: start in another project of the workspace instead of this one.
  "POST /api/term/new": post(({ cols, rows, project }) => {
    const p = project ? workspace()?.projects.find((x) => x.name === project) : null;
    return { id: terms.open(cols, rows, p && existsSync(p.path) ? p.path : root) };
  }),
  "POST /api/term/close": post(({ id }) => terms.close(String(id))),
  "POST /api/term/ask": post(async ({ id, text }) => {
    if (typeof text !== "string" || !text.trim()) throw new Error("expected text");
    const r = terms.recent(String(id ?? ""));
    return ask(text.trim(), r.cwd, r.text);
  }),
};

const wss = new WebSocketServer({ noServer: true });
const server = gatedServer(auth, async (req, res, url) => {
  const h = routes[`${req.method} ${url.pathname}`];
  if (h) return await h(req, res, url);
  if (asset(req, res, url)) return;
  res.writeHead(404).end();
}, (req, sock, head, url) => {
  // All of the page's streams on one socket (live-mux.ts); a stream on its own path still works.
  if (url.pathname === "/api/live") return wss.handleUpgrade(req, sock, head, (ws) => muxSocket(ws, (path) => streams[path] ? { local: streams[path]() } : null));
  const stream = streams[url.pathname];
  if (stream) return wss.handleUpgrade(req, sock, head, (ws) => wsEvents(ws, ...stream()));
  if (!["/api/term/ws", "/api/lsp"].includes(url.pathname)) { sock.destroy(); return; }
  wss.handleUpgrade(req, sock, head, (ws) => url.pathname === "/api/lsp" ? lsp.attach(ws, url.searchParams.get("lang") ?? "") : terms.attach(ws, url.searchParams.get("id") ?? ""));
});
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => { terms.closeAll(); chat.close(); findings.stop(); lsp.killAll(); process.exit(0); });
server.listen(port, host, () =>
  console.log(`serving ${name} on ${auth.link(host === "0.0.0.0" || host === "::" ? hostname() : host)}`),
);
