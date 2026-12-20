<script lang="ts">
  import { closeTab, dirtyFiles, saveTabs, statusOf, tabKey, ui } from "../lib/state.svelte";
  import Tab from "./ui/Tab.svelte";
  import Icon from "./ui/Icon.svelte";

  let bar: HTMLElement;
  const pick = (i: number) => { ui.home = false; ui.active = i; ui.picked = null; saveTabs(); };
  // Keep the active tab in view.
  $effect(() => { void ui.active; void ui.tabs.length; queueMicrotask(() => bar?.querySelector(".on")?.scrollIntoView({ block: "nearest", inline: "nearest" })); });
</script>

<div id="tabbar" class="segs" bind:this={bar}>
  <Tab class="maptab" on={ui.home} title="Home" label="Home" onselect={() => (ui.home = true)}>
    <Icon name="house" />
  </Tab>
  {#each ui.tabs as t, i (tabKey(t))}
    {#if t.kind === "map"}
      <Tab class="maptab" on={!ui.home && i === ui.active} title="The map: the agents’ diagrams" label="Map" onselect={() => pick(i)}>
        <Icon name="workflow" />
      </Tab>
    {:else}
      {@const st = t.kind === "file" ? statusOf(t.path) : null}
      <Tab class="ctab" on={!ui.home && i === ui.active} title={t.kind === "guardrails" ? "Guardrails: what keeps the agents' work right" : t.kind === "mrs" ? "The open merge requests" + (t.project ? " of " + t.project : "") : t.kind === "file" ? t.path : t.kind === "diff" ? (t.staged ? "staged changes in " : "changes in ") + t.path : t.kind === "copy" ? "an agent's changes in its copy of " + t.path : "commit " + t.sha}
        onselect={() => pick(i)} onclose={() => closeTab(i)}>
        {#if t.kind === "guardrails"}<Icon name="shield" size={14} class="ti" />guardrails{:else if t.kind === "mrs"}<Icon name="git-pull-request" size={14} class="ti" />merge requests{#if t.project}<span class="muted"> · {t.project}</span>{/if}{:else if t.kind === "file"}{t.path.split("/").pop()}{:else if t.kind === "diff"}<span class="ti" title={t.staged ? "staged" : "not staged"}>Δ</span>{t.path.split("/").pop()}{#if t.staged}<span class="muted tstaged">staged</span>{/if}{:else if t.kind === "copy"}<Icon name="git-branch" size={14} class="ti" />{t.path.split("/").pop()}{:else}<span class="ti">●</span>{t.sha}{/if}
        {#if st}<span class="mark {st}">{st}</span>{/if}
        {#if t.kind === "file" && dirtyFiles.has(t.path)}<span class="unsaved" title="Unsaved changes">●</span>{/if}
      </Tab>
    {/if}
  {/each}
</div>
