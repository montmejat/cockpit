// The page's states, each opened the way a link or a key would open it, for the checks that look at
// the page in WebKitGTK (src/audit.ts). A new pane, panel or popover gets a scene here, so what it
// looks like on the owner's screen is checked like the rest.
//   name: shown in reports; query: added to the page's link (App.svelte reads tab=, file=, commit=…);
//   steps: JS run in the page once it has settled, each followed by its wait (ms).
import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join } from "node:path";

// A key pressed on the page (App.svelte listens on the window).
const key = (k, code, mods = {}) =>
  `document.body.dispatchEvent(new KeyboardEvent("keydown", { key: ${JSON.stringify(k)}, code: ${JSON.stringify(code)}, bubbles: true, cancelable: true, ...${JSON.stringify(mods)} }))`;

/** The scenes for project `dir` (the audit runs on cockpit's own checkout). */
export function scenes(dir) {
  let head; // a workspace's folder isn't a repository: no commit scene there
  try { head = execFileSync("git", ["-C", dir, "rev-parse", "HEAD"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { /* none */ }
  let diagram;
  try { diagram = readdirSync(join(dir, ".cockpit/diagrams")).find((f) => f.endsWith(".json") && f !== "code-index.json")?.replace(/\.json$/, ""); } catch { /* none */ }
  return [
    { name: "home" },
    { name: "file", query: "tab=files&file=src/serve.ts&line=40" },
    ...(head ? [{ name: "commit", query: `commit=${head}` }] : []),
    { name: "git", query: "tab=git" },
    { name: "project", query: "tab=project" },
    { name: "features", query: "panel=features" },
    { name: "guardrails", query: "tab=guardrails" },
    { name: "mrs", query: "tab=mrs" },
    ...(diagram ? [{ name: "diagram", query: `at=${diagram}` }] : []),
    { name: "palette", steps: [{ js: key("p", "KeyP", { ctrlKey: true }), wait: 800 }] },
    { name: "search", steps: [{ js: key("F", "KeyF", { ctrlKey: true, shiftKey: true }), wait: 800 }] },
    { name: "terminal", steps: [{ js: key("`", "Backquote", { ctrlKey: true }), wait: 1500 }] },
    { name: "help", steps: [{ js: key("F1", "F1"), wait: 600 }] },
    { name: "specimen", query: "specimen" },
    { name: "specimen-dark", query: "specimen", steps: [{ js: 'document.documentElement.dataset.theme = "dark"', wait: 400 }] },
  ];
}
