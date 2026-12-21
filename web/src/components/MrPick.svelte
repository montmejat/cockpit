<script lang="ts">
  // The git panel's review picker: one project's open merge requests (lib/mrs.svelte.ts), compact, one
  // line each (MrRows.svelte), to pick which to review there. "Open all in a tab" opens the Merge
  // requests tab, the whole workspace's (MrList.svelte).
  import { untrack } from "svelte";
  import { loadMrs, mrsOf } from "../lib/mrs.svelte";
  import { rows as rowsOf } from "../lib/mrstack";
  import type { Project } from "../lib/projects.svelte";
  import type { TrackedMr } from "../lib/types";
  import MrRows from "./MrRows.svelte";
  import Icon from "./ui/Icon.svelte";

  let { p, onpick, onall }: { p: Project; onpick: (m: TrackedMr) => void; onall?: () => void } = $props();

  const X = $derived(mrsOf(p.base, p.name));
  $effect(() => {
    const b = p.base, n = p.name;
    // untracked: loadMrs reads `loading`, which would make this effect run again each time a load
    // ended, and load again: the list asked over and over, its spinner always on.
    untrack(() => loadMrs(b, n));
    const t = setInterval(() => loadMrs(b, n, true), 120_000);
    return () => clearInterval(t);
  });
  const list = $derived(X.t?.list ?? []);
  const items = $derived(rowsOf(list, X.order).map((r) => ({ r, p, me: X.t?.me ?? null, forge: X.t?.forge ?? null })));
</script>

<div class="mrs compact">
  {#if !X.t}<div class="gempty"><span class="spin"></span> asking the forge…</div>
  {:else if X.t.error && !list.length}<div class="gempty err" title={X.t.error}>{X.t.error}</div>
  {:else if !items.length}<div class="gempty">no open merge requests</div>{/if}
  <MrRows {items} compact onpick={(m) => onpick(m)} />
  <!-- all of them in a tab, as the list's quiet last line -->
  {#if onall && list.length}<button class="mrall" onclick={onall} title="All of the workspace's in a tab, with your order and where each stands">
    <Icon name="square-arrow-out-up-right" size={12} />Open all in a tab</button>{/if}
</div>
