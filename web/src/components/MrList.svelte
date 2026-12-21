<script lang="ts">
  // The Merge requests tab's list: the open merge requests of every project of the workspace
  // (lib/mrs.svelte.ts, each project's own server), not only the one picked in the git panel. Each
  // stack from its base down, in your order, with where it stands (MrRows.svelte).
  //   Sections: by project, foldable cards like the Files tab's (FileTree.svelte); or "By topic", the
  //   feature or area each is about, as an agent grouped them on a click (src/mrtopics.ts), each row
  //   then saying its project. An MR opened since goes to "Other" until you regroup.
  //   Filters: all, the ones waiting on your review, yours, across the projects. A filtered-out MR
  //   under a shown one stays, dimmed.
  //   Your order: drag within a project's section (MrRows.svelte); not by topic, where a section
  //   mixes projects. Stacks stay within their project.
  // Alone (no workspace), one list, without sections.
  import type { Snippet } from "svelte";
  import { untrack } from "svelte";
  import { slide } from "svelte/transition";
  import { fold, groupBy, grouping, loadMrs, mrsOf, regroup, setOrder, type Mrs } from "../lib/mrs.svelte";
  import { ago, need, rows as rowsOf } from "../lib/mrstack";
  import { byTopic, forTopics, mrKey } from "../lib/mrgroups";
  import { many, projects, type Project } from "../lib/projects.svelte";
  import type { TrackedMr } from "../lib/types";
  import MrRows, { type Item } from "./MrRows.svelte";
  import Tab from "./ui/Tab.svelte";
  import Icon from "./ui/Icon.svelte";

  let { onpick }: { onpick: (m: TrackedMr, p: Project) => void } = $props();
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches; // no folding animation then

  const sets: { p: Project; x: Mrs }[] = projects.map((p) => ({ p, x: mrsOf(p.base, p.name) }));
  const loadAll = (fresh = false) => { for (const { p } of sets) loadMrs(p.base, p.name, fresh); };
  $effect(() => {
    // untracked: loadMrs reads `loading`, which would make this effect run again each time a load
    // ended, and load again: the list asked over and over, its spinner always on.
    untrack(() => loadAll());
    const t = setInterval(() => loadAll(true), 120_000);
    return () => clearInterval(t);
  });
  const loading = $derived(sets.some((s) => s.x.loading));
  // "updated …": the oldest of the projects' answers; it keeps up with the clock, not only with the next load
  let now = $state(Date.now());
  $effect(() => { const t = setInterval(() => (now = Date.now()), 30_000); return () => clearInterval(t); });
  const at = $derived(Math.min(...sets.map((s) => s.x.t?.at ?? Infinity)));
  const updated = $derived(at === Infinity ? "" : now - at < 60_000 ? "updated just now" : `updated ${ago(new Date(at).toISOString(), now)} ago`);

  type Filter = "all" | "review" | "yours";
  let filter = $state<Filter>("all");
  const keep = (me: string | null) => (filter === "all" ? undefined : (m: TrackedMr) => need(m, me) === filter);
  const counts = $derived.by(() => {
    const c = { all: 0, review: 0, yours: 0 };
    for (const { x } of sets) for (const m of x.t?.list ?? []) { c.all++; const n = need(m, x.t?.me ?? null); if (n) c[n]++; }
    return c;
  });

  // Each project's MRs as rows, the filter applied; `all` unfiltered, for moving one in your order.
  const item = (p: Project, x: Mrs) => (r: Item["r"]): Item => ({ r, p, me: x.t?.me ?? null, forge: x.t?.forge ?? null });
  const per = $derived(sets.map(({ p, x }) => {
    const list = x.t?.list ?? [];
    return { p, x, list, items: rowsOf(list, x.order, keep(x.t?.me ?? null)).map(item(p, x)), all: rowsOf(list, x.order) };
  }));
  // By topic: the agent's topics, each with its MRs project by project (stacks within a project)
  const byTopicMode = $derived(grouping.by === "topic" && !!grouping.topics);
  const topics = $derived(!grouping.topics ? [] : byTopic(grouping.topics.topics, per.flatMap((s) => s.list.map((m) => ({ s, m }))), (y) => mrKey(y.s.p.name, y.m))
    .map((t) => ({
      name: t.name,
      items: per.flatMap((s) => {
        const mine = t.items.filter((y) => y.s === s).map((y) => y.m);
        return mine.length ? rowsOf(mine, s.x.order, keep(s.x.t?.me ?? null)).map(item(s.p, s.x)) : [];
      }),
    })).filter((t) => t.items.length));
  const shown = $derived(per.reduce((n, s) => n + s.items.length, 0));
  const asking = $derived(sets.every((s) => !s.x.t)), answered = $derived(sets.every((s) => s.x.t));
  const errors = $derived(per.filter((s) => s.x.t?.error && !s.list.length));
  const quiet = $derived(per.filter((s) => s.x.t && !s.x.t.error && !s.list.length).map((s) => s.p.name)); // nothing open there
  const grouped = $derived(grouping.topics ? (now - grouping.topics.at < 60_000 ? "grouped just now" : `grouped ${ago(new Date(grouping.topics.at).toISOString(), now)} ago`) : "");

  // "By topic": the agent once, the first time; after that, only Regroup asks it again
  function toTopic() {
    groupBy("topic");
    if (!grouping.topics) group();
  }
  const group = () => regroup(per.flatMap((s) => s.list.map((m) => forTopics(s.p.name, m))));
</script>

{#snippet section(id: string, name: string, title: string, count: number, body: Snippet)}
  {@const open = !grouping.folded.includes(id)}
  <div class="tcard mrcard" class:open>
    <!-- the whole header folds the card (the name's button covers it) -->
    <div class="tchead">
      <button class="tctoggle" onclick={() => fold(id, open)} {title} aria-expanded={open}>{name}</button>
      <span class="gcount">{count}</span>
      <Icon name="chevron-down" size={12} class="tcchev" />
    </div>
    {#if open}<div class="tcbody" transition:slide={{ duration: still ? 0 : 160 }}>{@render body()}</div>{/if}
  </div>
{/snippet}

<div class="mrs">
  <div class="mrhead">
    <h3>Merge requests</h3>
    <div class="segs mrfilter" role="tablist">
      <Tab on={filter === "all"} onselect={() => (filter = "all")}>All<span class="gcount">{counts.all}</span></Tab>
      <Tab on={filter === "review"} onselect={() => (filter = "review")} title="Waiting on your review">To review<span class="gcount">{counts.review}</span></Tab>
      <Tab on={filter === "yours"} onselect={() => (filter = "yours")} title="Opened by you">Yours<span class="gcount">{counts.yours}</span></Tab>
    </div>
    <div class="segs mrfilter" role="tablist" aria-label="Sections">
      <Tab on={!byTopicMode} onselect={() => groupBy("project")} title={many ? "A section per project" : "One list"}>{many ? "By project" : "List"}</Tab>
      <Tab on={byTopicMode} onselect={toTopic} title={grouping.topics ? "By feature or area, as an agent grouped them" : "Group them by feature or area: an agent reads their titles, branches and labels (one call)"}>
        {#if grouping.busy}<span class="spin"></span>{/if}By topic</Tab>
    </div>
    <span class="grow"></span>
    {#if updated}<span class="muted mrat">{updated}</span>{/if}
    <button class="gicon" class:busy={loading} disabled={loading} onclick={() => loadAll(true)} title="Ask the forge again (it refreshes every two minutes on its own)" aria-label="Refresh">{#if loading}<span class="spin"></span>{:else}↻{/if}</button>
  </div>
  {#if grouping.error}<p class="mrnote err">{grouping.error}</p>
  {:else if byTopicMode}<p class="mrnote">{grouped} by an agent, from titles and branches · <button class="link" onclick={group} disabled={grouping.busy}>{grouping.busy ? "regrouping…" : "Regroup"}</button></p>{/if}

  {#if asking}<div class="gempty"><span class="spin"></span> asking the forge…</div>
  {:else if answered && !shown && !errors.length}<div class="gempty">{filter === "review" ? "nothing waiting on your review" : filter === "yours" ? "none of yours open" : "no open merge requests"}</div>{/if}

  {#if byTopicMode}
    {#each errors as s (s.p.name)}<div class="gempty err" title={s.x.t?.error}>{many ? s.p.name + ": " : ""}{s.x.t?.error}</div>{/each}
    {#each topics as t (t.name)}
      {#snippet body()}<MrRows items={t.items} chip={many} {onpick} />{/snippet}
      {@render section("t:" + t.name, t.name, t.name, t.items.length, body)}
    {/each}
  {:else if !many}
    {@const s = per[0]}
    {#if s.x.t?.error && !s.list.length}<div class="gempty err" title={s.x.t.error}>{s.x.t.error}</div>{/if}
    <MrRows items={s.items} all={s.all} order={s.x.order} setorder={(o) => setOrder(s.p.base, s.p.name, o)} {onpick} />
  {:else}
    {#each per as s (s.p.name)}
      {#if s.items.length || (s.x.t?.error && !s.list.length) || !s.x.t}
        {#snippet body()}
          {#if !s.x.t}<div class="gempty"><span class="spin"></span> asking the forge…</div>
          {:else if s.x.t.error && !s.list.length}<div class="gempty err" title={s.x.t.error}>{s.x.t.error}</div>
          {:else}<MrRows items={s.items} all={s.all} order={s.x.order} setorder={(o) => setOrder(s.p.base, s.p.name, o)} {onpick} />{/if}
        {/snippet}
        {@render section("p:" + s.p.name, s.p.name, s.p.path, s.items.length, body)}
      {/if}
    {/each}
    {#if filter === "all" && quiet.length && !asking}<p class="mrnote">nothing open in {quiet.join(", ")}</p>{/if}
  {/if}
</div>
