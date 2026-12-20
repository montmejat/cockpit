<h1 align="center">cockpit</h1>

<p align="center">
  <b>See what your AI agents are building, while they build it.</b><br>
  A live map of your project, drawn and kept true by the agents, beside the files, git, terminals and the agent chat.
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/media/map-dark.gif">
    <img src="docs/media/map-light.gif" alt="Hovering and clicking boxes on cockpit's map, then double-clicking down to a detail diagram and into the code of one box" width="900">
  </picture>
</p>

Agents write a lot of code fast; reading all of it is not an option. Cockpit has them keep a short
description of the project in its repo (`.cockpit/`: the features and a few diagrams of how the
code works, every box linked to real code) and shows it live, with what is changing right now
projected onto it. You lead at whatever depth you choose and can always go one level deeper:
**diagram → detail diagram → the code of one box.**

- 🗺️ **A map that stays true.** The agents draw the diagrams; cockpit checks every link against the
  code and sends the agent back when its description drifts.
- ✨ **Changes light up.** Boxes whose code changed turn amber, boxes the agent is editing glow, and
  the diagram list says which diagrams a change reaches.
- 🤖 **The agent, built in.** Claude Code runs in the side panel on your own login, its turns
  recorded, its work checked by your project's guardrails before it stops.
- 🌿 **Git, review and terminals** in the same window, so you rarely leave it.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/media/changes-dark.gif">
    <img src="docs/media/changes-light.gif" alt="An edit turns a box amber; the diagram list shows which diagram it reaches; the git tab reverts it in two clicks; the project tab lists the features" width="900">
  </picture>
  <br><sub>An edit lands: its boxes turn amber and ☰ counts the diagrams it reaches. Revert it from the git tab, then check the features on the project tab.</sub>
</p>

## Run it

```sh
npm install
npm run build                               # the page (web/ → web/dist)
npm run serve -- ~/Projects/slipangle       # prints http://127.0.0.1:4173/?token=…
npm run serve -- ~/Projects/slipangle --host 0.0.0.0   # reachable from your network
npm test                                    # the server's parsers, the access check, git actions
```

Only a page opened with the server's token gets in: open the link it prints once, and the
browser keeps a cookie for that port. The token is kept per project in cockpit's state folder,
so a page left open keeps working when the server restarts; the desktop app makes a new one for
each server it starts. Listening on 127.0.0.1, the server also refuses requests that call it by
another name (a site pointing its own domain at 127.0.0.1).

Desktop app (Linux), a GTK 4 / libadwaita window (WebKitGTK 6) around the same server:

```sh
desktop/install.sh            # once: needs gtk4-devel libadwaita-devel webkitgtk6.0-devel
cockpit ~/Projects/slipangle  # or open "cockpit" from the app menu (reopens the last project)
cockpit --pick                # choose a project in a new window ("New Window" on the launcher icon, or Ctrl+Enter in the app grid)
```

It starts the server on a free port, shows the page, and stops the server when the window
closes. GNOME draws the window's rounded corners and shadow; the page's header is the title bar.
The project name in the header opens another folder or a recent one (Ctrl+O), in the same
window; the project you leave keeps its server running, so switching back is instant.
On a screen faster than 60Hz where WebKit can't follow the display's refresh (NVIDIA), the stock
WebKitGTK still draws at 60: `COCKPIT_WEBKIT_LIB=<dir of a patched libwebkitgtk-6.0> desktop/install.sh`
makes the app-menu launcher use one (~/Projects/Forks/webkit-120hz). `COCKPIT_DEVTOOLS=1` adds
Inspect Element to the right-click menu. Everything is bundled, so it works offline. The plan is to move the server to Rust piece
by piece, and the UI later once it stops changing.

Working on the page: `npm run dev:web` rebuilds it on every change; reload to see it (Ctrl+R or
F5 in the desktop app).

### Releases

`desktop/install.sh` makes the app run this checkout: what you (or an agent) edit is what runs.
To run a tested version instead, install a release:

```sh
desktop/release.sh              # fetch, build the newest release and switch the app to it
desktop/release.sh list         # the releases: * in use, + installed
desktop/release.sh v2026.11.25.1   # switch to that one (back to an older one, say)
```

To try changes before they're pushed, keep the release and run the checkout beside it:

```sh
desktop/dev.sh                  # build the page, add "cockpit dev" to the app menu, open it
```

"cockpit dev" is the installed app started on this checkout (`COCKPIT_HOME`); its top bar says
**dev**. After a page change, `npm run build` and it offers "reload page"; after a server change,
"restart cockpit". Push once you like it: CI then tags the release that "update" installs.

CI (`.github/workflows/ci.yml`) runs the guardrails' checks on every push, on Fedora so the
desktop app builds too: `npm run guardrails` runs the same ones locally. Each push to master
that passes is tagged `vYYYY.MM.DD.N` (with a GitHub release listing its commits). A release is
built where it runs, in `~/.local/share/cockpit/releases/<tag>`, the newest 5 kept; the project
tab ends with which cockpit runs (`cockpit v2026.11.25.1`, or `cockpit dev …` from a checkout).
Running windows keep their version until they're reopened.

## Where cockpit keeps things

Nothing about the projects you open is kept in this checkout:

- settings and your corrections: `~/.config/cockpit/projects/<project>/` (`index.json`);
- workspaces: `~/.config/cockpit/workspaces/<name>/` (below);
- what cockpit generates (code index, turns, chats) under
  `~/.local/share/cockpit/projects/<project>/` (`$COCKPIT_STATE` moves it), turn snapshots in
  `~/.local/share/cockpit/snapshots/` (a git store of cockpit's own: no objects, refs or
  worktrees in the project's `.git`), model-call cache in `~/.local/share/cockpit/.cache/`.

`data/<project>/` and `out/<project>/` in the checkout are still used for projects that already
have them.

## What's on the page

- **Map** (first tab): the agents' diagrams. Hover a box for what it is, click it for a card with
  its code links (ⓘ by the breadcrumb does the same for the diagram), double-click (or scroll in)
  to go into its detail diagram or its code; Esc, scrolling out or the breadcrumb comes back up.
