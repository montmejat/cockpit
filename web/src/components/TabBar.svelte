<script lang="ts">
  import { closeTab, dirtyFiles, saveTabs, statusOf, tabKey, ui } from "../lib/state.svelte";
  import Tab from "./ui/Tab.svelte";

  let bar: HTMLElement;
  const pick = (i: number) => { ui.home = false; ui.active = i; ui.picked = null; saveTabs(); };
  // Keep the active tab in view.
  $effect(() => { void ui.active; void ui.tabs.length; queueMicrotask(() => bar?.querySelector(".on")?.scrollIntoView({ block: "nearest", inline: "nearest" })); });
</script>

<div id="tabbar" class="segs" bind:this={bar}>
  <Tab class="maptab" on={ui.home} title="Home" label="Home" onselect={() => (ui.home = true)}>
    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M1.5 8 8 2.5 14.5 8M3.5 6.5v7h3v-4h3v4h3v-7" /></svg>
  </Tab>
  {#each ui.tabs as t, i (tabKey(t))}
    {#if t.kind === "map"}
      <Tab class="maptab" on={!ui.home && i === ui.active} title="The map: the agents’ diagrams" label="Map" onselect={() => pick(i)}>
        <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><rect x="1.5" y="2.5" width="4" height="3" rx="1" /><rect x="10.5" y="2.5" width="4" height="3" rx="1" /><rect x="6.5" y="10.5" width="4" height="3" rx="1" /><path d="M3.5 5.5v2h9v-2M8.5 7.5v3" /></svg>
      </Tab>
    {:else}
      {@const st = t.kind === "file" ? statusOf(t.path) : null}
      <Tab class="ctab" on={!ui.home && i === ui.active} title={t.kind === "guardrails" ? "Guardrails: what keeps the agents' work right" : t.kind === "mrs" ? "The open merge requests" + (t.project ? " of " + t.project : "") : t.kind === "file" ? t.path : t.kind === "diff" ? (t.staged ? "staged changes in " : "changes in ") + t.path : t.kind === "copy" ? "an agent's changes in its copy of " + t.path : "commit " + t.sha}
        onselect={() => pick(i)} onclose={() => closeTab(i)}>
        {#if t.kind === "guardrails"}<svg class="ti" viewBox="0 0 14 14" width="14" height="14" aria-hidden="true"><path d="M7 1.5l4.5 1.8V7c0 2.8-2 4.8-4.5 5.8C4.5 11.8 2.5 9.8 2.5 7V3.3z" /></svg>guardrails{:else if t.kind === "mrs"}<svg class="ti" viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><path d="M3.5 3.5v7M8.5 8.5v-3c0-1.5-1-2-2-2h-1M4.5 2.5a1 1 0 1 1-2 0 1 1 0 1 1 2 0M9.5 9.5a1 1 0 1 1-2 0 1 1 0 1 1 2 0" /></svg>merge requests{#if t.project}<span class="muted"> · {t.project}</span>{/if}{:else if t.kind === "file"}{t.path.split("/").pop()}{:else if t.kind === "diff"}<span class="ti" title={t.staged ? "staged" : "not staged"}>Δ</span>{t.path.split("/").pop()}{#if t.staged}<span class="muted tstaged">staged</span>{/if}{:else if t.kind === "copy"}<svg class="ti" viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><path d="M3.5 3.5v5M3.5 7.5c0-2.5 5-1 5-3M4.5 2.5a1 1 0 1 1-2 0 1 1 0 1 1 2 0M4.5 9.5a1 1 0 1 1-2 0 1 1 0 1 1 2 0M9.5 3.5a1 1 0 1 1-2 0 1 1 0 1 1 2 0" /></svg>{t.path.split("/").pop()}{:else}<span class="ti">●</span>{t.sha}{/if}
        {#if st}<span class="mark {st}">{st}</span>{/if}
        {#if t.kind === "file" && dirtyFiles.has(t.path)}<span class="unsaved" title="Unsaved changes">●</span>{/if}
      </Tab>
    {/if}
  {/each}
</div>
