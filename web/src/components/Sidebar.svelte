<script lang="ts">
  // The left side: files, git, and the project (features, tests, guardrails), as a segmented control.
  // A tab's badge says when it needs a look: uncommitted files on git, something wrong on project.
  import FileTree from "./FileTree.svelte";
  import GitPane from "./GitPane.svelte";
  import ProjectPane from "./ProjectPane.svelte";
  import Grip, { savedWidth } from "./Grip.svelte";
  import Icon from "./ui/Icon.svelte";
  import IconButton from "./ui/IconButton.svelte";
  import ProjectPick from "./ui/ProjectPick.svelte";
  import Tab from "./ui/Tab.svelte";
  import { collapseAll, folders, M, rootKey, S, store, ui, type Side } from "../lib/state.svelte";
  import { many, projects } from "../lib/projects.svelte";
  import type { IconName } from "../lib/icons";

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
  const tabs: { id: Side; word: string; label: string; icon: IconName }[] = [
    { id: "files", word: "Files", label: "Files", icon: "file" },
    { id: "git", word: "Git", label: "Git: changes and history", icon: "git-branch" },
    { id: "project", word: "Project", label: "Project: features, tests, guardrails", icon: "clipboard-list" },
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
        <Icon name={x.icon} />{x.word}
        {#if badge(x.id)}<span class="sbadge">{badge(x.id)}</span>{/if}
      </Tab>
    {/each}
  </div>
  {#if ui.side === "files" && !many}
    <!-- over the tree, outside its scroller (as VS Code does): what it is of, and the fold button,
         shown while the pointer is over the sidebar; the scrollbar starts below it. In a workspace,
         each project already has its own root heading in the tree, so the fold button floats cleanly
         at the top-right of the tree on hover instead of adding a duplicate bar. -->
    <div class="ftop"><span class="ftname" title={S.project}>{S.project}</span>
      <button type="button" class="ftfold" class:done={!anyOpen} class:folding title={anyOpen ? "Fold every folder" : "Every folder is folded"} aria-label="Fold every folder" onclick={foldAll} onanimationend={() => (folding = false)}>
        <Icon name="chevrons-down-up" size={14} /></button></div>
  {:else if ui.side === "files" && many}
    <button type="button" class="ftfold ftfloat" class:done={!anyOpen} class:folding title={anyOpen ? "Fold every folder" : "Every folder is folded"} aria-label="Fold every folder" onclick={foldAll} onanimationend={() => (folding = false)}>
      <Icon name="chevrons-down-up" size={14} /></button>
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
