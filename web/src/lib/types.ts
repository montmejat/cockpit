// What the server sends (src/project-server.ts state()), and the shapes the page passes around.

export interface DiagramNode {
  id: string; label: string; tldr?: string; explain: string; anchors?: string[];
  in?: string; zone?: boolean; outside?: boolean; focus?: boolean; total?: boolean;
  start?: boolean; end?: boolean; carries?: boolean; detail?: string;
}
export interface DiagramEdge { from: string; to: string; label: string; explain?: string; next?: boolean }
export interface Diagram {
  id: string; question: string; kind: "loop" | "pipeline" | "dataflow" | "zones";
  tldr?: string; answer: string; rate?: string; why: string;
  nodes: DiagramNode[]; edges: DiagramEdge[];
}
export interface Feature { id: string; name: string; status: "working" | "partial" | "broken" | "planned"; description: string; modules: string[]; note?: string }
export interface GitFile { x: string; y: string; path: string }
export interface Live {
  root?: string; // the project folder (for the language servers)
  desktop?: { accent: string | null; buttons: string | null }; // GNOME's accent and window buttons
  project: string;
  diagrams: Diagram[];
  problems: { where: string; problem: string }[];
  modules: { id: string; file: string; items: { key: string; line: number; end?: number }[] }[];
  layout: Record<string, Record<string, { x: number; y: number }>>;
  live: { id: string; prompt: string; startedAt: string; chat: boolean; touched: string[] } | null;
  files: string[];
  status: GitFile[];
  changedFiles: string[];
  changedItems: string[];
  fileRevs: Record<string, number>;
  cockpit?: { restart: string[]; page: number; version: string; release: boolean; update?: { latest: string | null; busy: boolean; installed: string | null; error: string | null } }; // cockpit's own code newer than what runs (project-server.ts, freshness)
  git: { branch: string | null; head: string; upstream: string | null; ahead: number; behind: number };
  lines: number;
  features: Feature[];
  tests: {
    unit: { module: string; file: string; crate: string; tests: { name: string; line: number }[] }[];
    integration: { file: string; tests: { name: string; line: number }[] }[];
  };
  summary: string;
  code: boolean; // the project has code (a Cargo.toml, CMakeLists.txt…): only then is it described in .cockpit/
  review: Review | null;
  workspace: Workspace | null;
  guardrails: Guardrails;
  // .cockpit/ kept out of the project's git, following its branches, synced (src/private.ts)
  private: { mode: "none" | "committed" | "off" | "on"; host: string | null; remote: string | null; synced: number | null; busy: string | null; error: string | null; note: string | null };
}
// Guardrails (src/guardrails.ts): checks and rules in .cockpit/guardrails.json, by layer.
export type Layer = "design" | "static" | "verification" | "prose";
export interface Check { id: string; name: string; run: string; timeout?: number }
export interface Rule { id: string; rule: string; why: string; layer: Layer; checks?: string[]; since?: string }
export interface CheckResult { id: string; ok: boolean; exit: number | null; at: string; ms: number; output: string }
// What agents read and what CI enforces, found in the repo (src/agent-docs.ts).
export type When = "always" | "file" | "relevant" | "look";
export interface AgentDoc { path: string; inside: boolean; says: string; lines: number; claude: When; cursor: When; globs?: string[]; hits?: number }
export interface AgentDocs {
  docs: AgentDoc[];
  folders: { dir: string; says: string; docs: { path: string; says: string }[] }[];
  ci: { name: string; layer: Layer; file: string; line: number; note: string }[];
}
export type Guardrails =
  | { on: false; told: AgentDocs }
  | { on: true; checks: Check[]; rules: Rule[]; problems: { where: string; problem: string }[]; results: Record<string, CheckResult>; running: string[]; told: AgentDocs; trusted: boolean };
// The workspace this project is in (src/workspace.ts): projects that work together.
export interface Workspace { name: string; dir: string; system: string | null; projects: { name: string; path: string; summary: string | null; here: boolean }[] }
export interface MergeRequest { id: number; ref: string; title: string; source: string; target: string; author: string; url: string; draft: boolean; fork: boolean }
// An open MR in the tracker (src/mrs.ts): where it stands and who reviews it.
export type ReviewState = "approved" | "changes" | "reviewed" | "waiting";
export interface TrackedMr extends MergeRequest {
  created: string; updated: string; assignees: string[];
  reviewers: { name: string; state: ReviewState }[];
  approvals: { left: number; required: number } | null; approved: boolean;
  ci: "pass" | "fail" | "running" | null; ready: boolean; blocker: string | null;
  threads: { open: number; all: number } | null; size: { add: number; del: number; files: number } | null; labels: string[];
}
export interface Tracker { forge: "gitlab" | "github" | null; me: string | null; list: TrackedMr[]; error?: string; at: number }
export interface BranchMr extends MergeRequest { state: "open" | "merged" | "closed"; review: "approved" | "changes" | "required" | null; checks: { pass: number; fail: number; pending: number } }
// Review mode (src/review.ts): what the checked-out branch changes against its target.
export interface Review {
  mr: MergeRequest | null; branch: string; target: string; returnTo: string | null;
  base: string | null; error: string | null; commits: number;
  files: { path: string; st: string }[];
  changedFiles: string[]; changedItems: string[];
  impacted: string[]; // modules that use changed ones
  diagrams: Record<string, { isNew: boolean; added: string[]; removed: { id: string; label: string }[] }>;
  removedDiagrams: { id: string; question: string }[];
  threads: Thread[] | null; // the merge request's discussions; null: not fetched (yet), or no merge request
  threadsError: string | null;
  findings: Findings;
}
// What the agent found in the review (src/findings.ts). at null: not run yet; dropped: how many
// didn't hold when checked; skipped: files left out of a change too large to read whole.
export interface Findings { busy: string; error: string | null; at: string | null; head: string | null; list: Finding[]; dropped: number; skipped: string[] }
// gone: its line was changed since.
export interface Finding { id: string; path: string; line: number; claim: string; when: string; severity: "breaks" | "risk"; gone: boolean }
// A discussion on the merge request (src/review.ts): on a file's line (line in the new version,
// or oldLine on a removed one), or on the whole request (path null). `older`: written against
// another commit than the one checked out, so its line may have moved.
export interface Thread {
  id: string; path: string | null; line: number | null; oldLine: number | null; head: string | null; older: boolean;
  resolved: boolean | null; url: string | null;
  notes: { author: string; body: string; at: string }[];
}
export interface TermMeta { id: string; n: number; cwd: string; running: string | null; exited?: number | null; last: { cmd: string; exit?: number } | null }

// Center tabs. The map is always the first one; files and commits open next to the active tab.
export type Tab =
  | { kind: "map"; id: string | null; code: string | null; project?: string } // project: another of the workspace's (projects.svelte.ts)
  | { kind: "file"; path: string; line?: number; end?: number; mini?: string; at?: number }
  | { kind: "commit"; sha: string; project?: string } // project: another project of the workspace (projects.svelte.ts)
  | { kind: "diff"; path: string; staged: boolean }
  | { kind: "copy"; id: string; path: string } // a file an agent changed in its own copy of the project
  | { kind: "guardrails" }
  | { kind: "mrs"; project?: string } // the open merge requests (MrList.svelte); project: another of the workspace's

export interface Hunk { at: number; added: number; removed: string[] }
export interface Commit { hash: string; parents: string[]; sha: string; subject: string; author: string; date: string; refs: string[] }

export interface ChatItem { id: string; kind: string; at: string; [k: string]: any }
export interface ChatSession { id: string; n: number; title: string; preview: string; at: number; branch: string | null; here: boolean; busy?: boolean; asking?: boolean; copy?: boolean }
// The agents cockpit holds (src/chat.ts, AgentInfo): the open conversation's and any still working elsewhere.
// An agent the server holds (src/chat.ts). pane: the pane showing it, if the shown tab has it; tab: the tab it is in; unread: it finished unseen.
export interface ChatAgent { key: number; session: string | null; busy: boolean; asking: boolean; unread: boolean; copy: boolean; preview: string; pane: number | null; tab: number | null }
// A conversation's own copy of the project (src/copies.ts), and what it holds.
export type ChatCopy = { id: string; status: "open" | "discarded"; files: { path: string; st: string; added: number; removed: number }[]; clash: string[]; doing: string } | null;
// The chat's tabs, in order: each one's panes, top to bottom, and the conversation (agent's key) each shows.
export type ChatTabs = { id: number; panes: { pane: number; key: number }[] }[];
export interface Usage { plan?: string | null; windows: { name: string; pct: number; resets: string | null }[]; error?: string }
