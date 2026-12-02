<script lang="ts">
  // The left side: files, git, and the project (features, tests, guardrails), as a segmented control.
  // A tab's badge says when it needs a look: uncommitted files on git, something wrong on project.
  import FileTree from "./FileTree.svelte";
  import GitPane from "./GitPane.svelte";
  import ProjectPane from "./ProjectPane.svelte";
  import Grip, { savedWidth } from "./Grip.svelte";
  import IconButton from "./ui/IconButton.svelte";
  import ProjectPick from "./ui/ProjectPick.svelte";
  import Tab from "./ui/Tab.svelte";
  import { collapseAll, folders, M, rootKey, S, store, ui, type Side } from "../lib/state.svelte";
  import { many, projects } from "../lib/projects.svelte";

  $effect(() => store.set("cockpit-tab", ui.side));

  // Its width: drag the right edge (kept between visits), double-click the edge for the default.
  let width = $state(savedWidth("cockpit-side-width", 280));
  // Every folder in the tree (a workspace's project rows too), folded by the ⌃ button over the tree (shown on hover) or a click on the files tab while on it.
  const roots = many ? projects.map((x) => rootKey(x.prefix)) : [];
  const dirs = $derived.by(() => {
    const out = new Set<string>(roots);
    for (const x of projects) for (const f of x.L.files) { const parts = (x.prefix + f).split("/"); for (let i = 1; i < parts.length; i++) out.add(parts.slice(0, i).join("/") + "/"); }
    return [...out];
  });
  // The fold button says when there's nothing left to fold, and its chevrons close up when it folds.
  const anyOpen = $derived(roots.some((d) => folders[d] ?? true) || dirs.some((d) => folders[d]));
  let folding = $state(false);
  const foldAll = () => { if (anyOpen) folding = true; collapseAll(dirs); };
  const gr = $derived(M.guardrails);
  const wrong = $derived(M.problems.length + (gr.on ? gr.checks.filter((c) => gr.results[c.id] && !gr.results[c.id].ok).length : 0));
  const tabs: { id: Side; word: string; label: string; icon: string }[] = [
    { id: "files", word: "Files", label: "Files", icon: "M3.5 1.5h6l3 3v10h-9zM9.5 1.5v3h3" },
    { id: "git", word: "Git", label: "Git: changes and history", icon: "M4.5 5.5v5M11.5 6.5c0 2.5-7 1.5-7 4M6.5 3.5a2 2 0 1 1-4 0 2 2 0 1 1 4 0M6.5 12.5a2 2 0 1 1-4 0 2 2 0 1 1 4 0M13.5 4.5a2 2 0 1 1-4 0 2 2 0 1 1 4 0" },
    { id: "project", word: "Project", label: "Project: features, tests, guardrails", icon: "M8.5 2.5l6 3-6 3-6-3zM2.5 8.5l6 3 6-3M2.5 11.5l6 3 6-3" },
  ];
  // In a workspace, one project's git at a time, picked from its name (remembered).
  let gitProj = $state(store.get("cockpit-git-project", ""));
  const gitP = $derived(projects.find((x) => x.name === gitProj) ?? projects.find((x) => x.here) ?? projects[0]);
  const pickGit = (name: string) => { gitProj = name; store.set("cockpit-git-project", name); };
  const badge = (id: Side) => (id === "git" ? projects.reduce((n, x) => n + x.L.status.length, 0) : id === "project" ? wrong : 0);
</script>

<nav id="side" style:width="{width}px">
  <Grip bind:width def={280} key="cockpit-side-width" edge="right" />
  <div class="stabs segs" role="tablist">
    {#each tabs as x (x.id)}
      <!-- clicking the files tab while on it folds every folder -->
      <Tab fill class={x.id === "project" ? "stab bad" : "stab"} on={ui.side === x.id} title={x.label === x.word ? undefined : x.label}
        onselect={() => { if (x.id === "files" && ui.side === "files") foldAll(); else ui.side = x.id; }}>
        <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d={x.icon} /></svg>{x.word}
        {#if badge(x.id)}<span class="sbadge">{badge(x.id)}</span>{/if}
      </Tab>
    {/each}
  </div>
  {#if ui.side === "files"}
    <!-- over the tree, outside its scroller (as VS Code does): what it is of, and the fold button,
         shown while the pointer is over the sidebar; the scrollbar starts below it -->
    <div class="ftop"><span class="ftname" title={S.workspace ? "Workspace " + S.workspace.name : S.project}>{S.workspace?.name ?? S.project}</span>
      <button type="button" class="ftfold" class:done={!anyOpen} class:folding title={anyOpen ? "Fold every folder" : "Every folder is folded"} aria-label="Fold every folder" onclick={foldAll} onanimationend={() => (folding = false)}>
        <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><path d="M3.5 5.5l3-3 3 3M3.5 10.5l3-3 3 3" /></svg></button></div>
  {/if}
  {#if ui.side === "git" && many}
    <!-- in a workspace, the project the git panel shows: a header over it, outside it (like the
         Files tab's), its name, opening the list of projects, and its change count -->
    {@const n = gitP.L.status.length}
    <div class="gtop">
      <ProjectPick value={gitP} onpick={pickGit} count={(x) => x.L.status.length} />
      <span class="grow"></span>
      {#if n}<span class="gtcount" title="{n} uncommitted file{n > 1 ? 's' : ''} in {gitP.name}">{n} change{n > 1 ? "s" : ""}</span>{/if}
    </div>
  {/if}
  <div id="sidebody">
    {#if ui.side === "files"}
      <FileTree />{:else if ui.side === "git"}
      <!-- the git pane fills the side's height: its history takes what's left and scrolls in itself -->
      <div class="gitwrap">
      {#if many}{#key gitP.name}<GitPane p={gitP} />{/key}
      {:else}<GitPane />{/if}
      </div>{:else}<ProjectPane />{/if}
  </div>
</nav>
