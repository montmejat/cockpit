<script lang="ts" module>
  import type { Row } from "../lib/mrstack";
  import type { Project } from "../lib/projects.svelte";
  // A row and what it needs to know of its project: the forge, who you are there.
  export type Item = { r: Row; p: Project; me: string | null; forge: "gitlab" | "github" | null };
</script>

<script lang="ts">
  // A list of open merge requests, one row each (lib/mrstack.ts gives the rows: stacks from their base
  // down, in your order). Used by the Merge requests tab, a list per section (MrList.svelte), and by
  // the git panel's review picker, compact: one line each (MrPick.svelte).
  //   Your order: drag a row (a stack moves as one; MRs on the same MR among themselves), or
  //   Alt+k / Alt+j on the focused row, when the list is one project's and `setorder` is given.
  //   j k move between rows, across the tab's sections too; Enter reviews (arrows work too).
  //   `chip`: each row says its project (a section of several projects' MRs).
  import { aside, ago, bare, blocks, landing, moved, need, slot, short, standing, stepped } from "../lib/mrstack";
  import { mrKey } from "../lib/mrgroups";
  import type { TrackedMr } from "../lib/types";
  import Icon from "./ui/Icon.svelte";

  let { items, all = [], order = [], setorder, compact = false, chip = false, onpick }: {
    items: Item[]; all?: Row[]; order?: string[]; setorder?: (o: string[]) => void; compact?: boolean; chip?: boolean;
    onpick: (m: TrackedMr, p: Project) => void;
  } = $props();
  const shown = $derived(items.map((x) => x.r));
  const reviewing = (x: Item) => x.p.L.review?.mr?.id === x.r.mr.id;

  const initials = (u: string) => u.split(/[._\-\s]+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("");
  const STATE = { approved: "approved", changes: "asked for changes", reviewed: "commented", waiting: "hasn't reviewed yet" } as const;
  const approvals = (m: TrackedMr) => m.approvals && m.approvals.required ? `${m.approvals.required - m.approvals.left}/${m.approvals.required}` : "";
  const tip = (x: Item) => [
    `${x.r.mr.ref} ${x.r.mr.title}`, `${x.p.name}: ${x.r.mr.source} → ${x.r.mr.target}${x.r.parent ? ` (on ${x.r.parent.ref}: merges after it)` : ""}`,
    `by ${x.r.mr.author} · opened ${ago(x.r.mr.created)} ago · updated ${ago(x.r.mr.updated)} ago`,
    x.r.mr.blocker ? "can't merge yet: " + x.r.mr.blocker : x.r.mr.ready ? "ready to merge" : "",
    x.r.mr.labels.length ? "labels: " + x.r.mr.labels.join(", ") : "",
  ].filter(Boolean).join("\n");

  // ---- your order: drag (pointer), or Alt+j / Alt+k ------------------------------------------
  // The dragged MR, with the ones stacked on it, lifts and slides into the slot under the pointer;
  // its siblings slide aside to make room (nothing overlaps); on release it stays there. Starts
  // after a few pixels, so a click stays a click.
  const ordered = $derived(!compact && !!setorder);
  type Drag = { ref: string; y0: number; scroll0: number; spans: [number, number][]; refs: string[]; at: number; to: number; h: number; hs: number[]; mids: number[] };
  let drag = $state<Drag | null>(null), settling = $state(false);
  let press: { ref: string; y: number; id: number; el: HTMLElement } | null = null;
  const scroller = () => listEl?.closest<HTMLElement>(".mrtab") ?? null;
  const base = () => (order.length ? order : shown.map((r) => r.mr.ref));
  function down(e: PointerEvent, r: Row) {
    if (!ordered || e.button !== 0 || (e.target as Element).closest("button, a")) return;
    press = { ref: r.mr.ref, y: e.clientY, id: e.pointerId, el: e.currentTarget as HTMLElement };
  }
  function begin(e: PointerEvent) {
    const b = blocks(shown, press!.ref), els = [...(listEl?.querySelectorAll<HTMLElement>(".mrrow2") ?? [])];
    if (!b || b.refs.length < 2 || !els.length) { press = null; return; }
    const box = (k: number) => els[k].getBoundingClientRect();
    const top = (sp: [number, number]) => box(sp[0]).top, bottom = (sp: [number, number]) => box(sp[1]).bottom;
    const hs = b.spans.map((s) => bottom(s) - top(s));
    drag = {
      ref: press!.ref, y0: press!.y, scroll0: scroller()?.scrollTop ?? 0, spans: b.spans, refs: b.refs, at: b.at, to: b.at,
      h: hs[b.at], hs, mids: b.spans.map((s) => (top(s) + bottom(s)) / 2),
    };
    press!.el.setPointerCapture(e.pointerId);
  }
  function move(e: PointerEvent) {
    if (press && !drag && !(e.buttons & 1)) { press = null; return; } // released elsewhere before it started
    if (press && !drag && Math.abs(e.clientY - press.y) > 4) begin(e);
    if (!drag) return;
    const sc = scroller();
    // near the scroller's edge: scroll along
    if (sc) { const r = sc.getBoundingClientRect(); if (e.clientY < r.top + 40) sc.scrollTop -= 12; else if (e.clientY > r.bottom - 40) sc.scrollTop += 12; }
    // where the pointer is, in the list as it was when the drag began
    const y = drag.mids[drag.at] + e.clientY - drag.y0 + (sc?.scrollTop ?? 0) - drag.scroll0;
    drag.to = landing(drag.mids, drag.at, y);
  }
  function up() {
    const d = drag;
    press = null;
    if (!d) return;
    if (d.to !== d.at) {
      // the new place shows at once, with no slide back from where the rows were pushed aside
      settling = true;
      setorder?.(moved(base(), all, d.ref, d.refs[d.to], d.to > d.at));
      requestAnimationFrame(() => requestAnimationFrame(() => (settling = false)));
    }
    drag = null;
  }
  // How far row i moves while dragging: with the dragged block, or aside for it.
  function offset(i: number): number {
    if (!drag) return 0;
    const k = drag.spans.findIndex(([a, b]) => i >= a && i <= b);
    if (k < 0) return 0;
    return k === drag.at ? slot(drag.hs, drag.at, drag.to) : aside(k, drag.at, drag.to, drag.h);
  }
  const lifted = (i: number) => !!drag && drag.spans[drag.at][0] <= i && i <= drag.spans[drag.at][1];
  let listEl: HTMLElement | undefined = $state();
  function keys(e: KeyboardEvent, x: Item) {
    if (e.ctrlKey || e.metaKey) return;
    const up = e.key === "k" || e.key === "K" || e.key === "ArrowUp", down = e.key === "j" || e.key === "J" || e.key === "ArrowDown";
    if (e.altKey && (up || down)) {
      if (!ordered) return;
      e.preventDefault();
      const key = mrKey(x.p.name, x.r.mr);
      setorder?.(stepped(base(), all, x.r.mr.ref, up ? -1 : 1));
      requestAnimationFrame(() => listEl?.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`)?.focus());
    } else if (up || down) {
      e.preventDefault();
      // the next row, in this list or the next section's
      const rows = [...(listEl?.closest(".mrs") ?? listEl)?.querySelectorAll<HTMLElement>(".mrrow2") ?? []];
      rows[rows.indexOf(e.currentTarget as HTMLElement) + (up ? -1 : 1)]?.focus();
    } else if (e.key === "Enter" && e.target === e.currentTarget) { e.preventDefault(); onpick(x.r.mr, x.p); }
  }
</script>

<div class="mrlist2" class:dragging={!!drag} bind:this={listEl} role="listbox" aria-label="Open merge requests" tabindex="-1">
  {#each items as x, i (mrKey(x.p.name, x.r.mr))}
    {@const r = x.r}
    {@const m = r.mr}
    {@const s = standing(m)}
    {@const n = need(m, x.me)}
    {@const on = reviewing(x)}
    <div class="mrrow2" role="option" aria-selected={on} tabindex="0" data-key={mrKey(x.p.name, m)}
      class:dim={r.dim} class:on class:lifted={lifted(i)} class:still={settling} class:fixed={!ordered}
      style:transform={drag && offset(i) ? `translateY(${offset(i)}px)` : null}
      onpointerdown={(e) => down(e, r)} onpointermove={move} onpointerup={up} onpointercancel={up} onkeydown={(e) => keys(e, x)}
      ondblclick={() => onpick(m, x.p)} onclick={() => compact && onpick(m, x.p)} title={tip(x)} style:--depth={Math.min(r.depth, 4)}>
      {#if !compact}<span class="mrgrip" aria-hidden="true">{#if ordered}<Icon name="grip-vertical" size={14} />{/if}</span>{/if}
      <span class="mrmain">
        {#if r.depth}<span class="mrel" aria-hidden="true"></span>{/if}
        <span class="mrref">{m.ref}</span><span class="mrtitle">{bare(m.title)}</span>
        {#if chip}<span class="mrneed proj" title="In project {x.p.name}">{x.p.name}</span>{/if}
        {#if n === "review"}<span class="mrneed review" title="Waiting on your review">review</span>{:else if n === "yours" && !compact}<span class="mrneed yours" title="Opened by you">yours</span>{/if}
      </span>
      {#if compact}
        <span class="mrdot {s.tone}" title={s.word}></span>
      {:else}
        <span class="mrstate {s.tone}" title={s.word === "—" ? "GitLab hasn't checked whether it can merge yet (it does when someone opens it)" : ""}>{s.word}</span>
        <span class="mrci {m.ci ?? ''}" title={m.ci === "pass" ? "CI passed" : m.ci === "fail" ? "CI failed" : m.ci === "running" ? "CI running" : "no pipeline"}></span>
        <span class="mrrev" title={m.reviewers.length ? m.reviewers.map((v) => `${v.name}: ${STATE[v.state]}`).join("\n") : "no reviewers"}>
          {#each m.reviewers.slice(0, 4) as v}<span class="mrav {v.state}" class:me={v.name === x.me}>{initials(v.name)}</span>{/each}{#if m.reviewers.length > 4}<span class="mrmore">+{m.reviewers.length - 4}</span>{/if}
          {#if approvals(m)}<span class="mrappr" class:ok={m.approved}>{approvals(m)}</span>{/if}
        </span>
        <span class="mrthr" title={m.threads ? `${m.threads.open} open discussion${m.threads.open === 1 ? "" : "s"} of ${m.threads.all}` : ""}>{#if m.threads?.open}💬 {m.threads.open}{/if}</span>
        <span class="mrsize" title={m.size ? `${m.size.files} file${m.size.files === 1 ? "" : "s"}` : ""}>{#if m.size}<i class="a">+{short(m.size.add)}</i> <i class="d">−{short(m.size.del)}</i>{/if}</span>
        <span class="mrwho" title={`${m.author}, updated ${ago(m.updated)} ago`}>{initials(m.author)} · {ago(m.updated)}</span>
        <span class="mracts">
          <button class="gicon" onclick={(e) => { e.stopPropagation(); onpick(m, x.p); }} title={on ? "Being reviewed" : `Review ${m.ref}: check it out and see what it changes`} disabled={on} aria-label="Review">◆</button>
          <a class="gicon" href={m.url} target="_blank" rel="noreferrer" title={`Open ${m.ref} on ${x.forge === "github" ? "GitHub" : "GitLab"}`} aria-label="Open on the forge" onclick={(e) => e.stopPropagation()}>↗</a>
        </span>
      {/if}
    </div>
  {/each}
</div>
