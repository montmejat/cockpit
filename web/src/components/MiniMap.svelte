<script lang="ts">
  // A small diagram floats over the code in file tabs: boxes with code in this file are outlined,
  // the ones whose code is on screen light up as you scroll. Hover a box to see its lines, click it
  // to go there. Drag the top bar to move it, the corner to resize it; both are remembered.
  // It stays inside the pane.
  import { onMount, tick } from "svelte";
  import type { Core } from "cytoscape";
  import IconButton from "./ui/IconButton.svelte";
  import Menu from "./ui/Menu.svelte";
  import { buildCy, fitCapped, resizeNow, restyle, syncCy } from "../lib/diagram";
  import { C, filesOfNode, fromMapFile, M, mapFile, nameOf, openFile, store, tldr, where } from "../lib/state.svelte";
  import type { Diagram, DiagramNode } from "../lib/types";

  let { path, view, cursor = 0, onlines, onjump }: { path: string; view: [number, number]; cursor?: number; onlines: (l: [number, number][]) => void; onjump: (line: number) => void } = $props();

  let el: HTMLElement, mcy: HTMLElement;
  let cy: Core | null = null;
  let folded = $state(false);
  let foot = $state("");
  let chosen: Record<string, string> = $state({}); // which diagram, per file, when several fit

  // The file as the map's project names it: none when it is another project's (a workspace).
  const raw = $derived(fromMapFile(path));
  const here = (d: Diagram) => d.nodes.filter((n) => filesOfNode(n).includes(raw ?? "")).length;
  const ds = $derived(raw ? M.diagrams.filter(here).sort((a, b) => here(b) - here(a)) : []);
  const d = $derived(ds.find((x) => x.id === chosen[path]) ?? ds[0] ?? null);
  // The lines a box covers in this file; a whole-module link covers the file but isn't "on screen".
  const ranges = (n: DiagramNode) => (n.anchors ?? []).map(where).filter((w) => w && w.file === raw && w.line).map((w) => [w!.line!, w!.end ?? w!.line!] as [number, number]);

  // Where you put it, in the pane; null until you move or resize it (the corner, from the CSS). It is
  // drawn inside the pane whatever its size then: a smaller pane (the terminal opening) moves and
  // shrinks it, and it comes back when there's room again.
  type Box = { left: number; top: number; width: number; height: number };
  let want: Box | null = null;
  let drawn: { w: number; h: number } | null = null; // its size as last placed; null while hidden
  const clamp = (v: number, hi: number) => Math.max(0, Math.min(v, hi));
  const pane = () => el.parentElement!;
  const size = () => ({ w: el.offsetWidth, h: el.offsetHeight });
  function place() {
    const p = pane();
    if (want && p.clientWidth && p.clientHeight) {
      const w = Math.min(want.width, p.clientWidth), h = folded ? el.offsetHeight : Math.min(want.height, p.clientHeight);
      const left = clamp(want.left, p.clientWidth - w), top = clamp(want.top, p.clientHeight - h);
      // the corner can't be pulled past the pane's edges either
      Object.assign(el.style, { left: left + "px", top: top + "px", width: w + "px", right: "auto", bottom: "auto",
        maxWidth: p.clientWidth - left + "px", maxHeight: p.clientHeight - top + "px" });
      if (!folded) el.style.height = h + "px";
    }
    drawn = el.offsetWidth ? size() : null;
  }
  onMount(() => {
    try { want = JSON.parse(store.get("cockpit-mini", "null")); } catch {}
    place();
    let t: ReturnType<typeof setTimeout>;
    const ro = new ResizeObserver((es) => {
      const { w, h } = size();
      if (!w) { drawn = null; return; }
      if (!drawn || es.some((e) => e.target !== el)) place();
      else if (!folded && (w !== drawn.w || h !== drawn.h)) {
        // you pulled the corner
        want = { left: el.offsetLeft, top: el.offsetTop, width: w, height: h };
        drawn = { w, h };
        keep();
      }
      if (!cy) return;
      resizeNow(cy);
      clearTimeout(t); t = setTimeout(() => { if (cy && !folded) fitCapped(cy, 16); }, 120);
    });
    ro.observe(el); ro.observe(pane());
    return () => { ro.disconnect(); cy?.destroy(); cy = null; };
  });
  const keep = () => store.set("cockpit-mini", JSON.stringify(want));
  async function fold() { folded = !folded; await tick(); place(); }

  $effect(() => {
    const dd = d;
    if (!mcy || !dd) return;
    JSON.stringify(dd); void path;
    const pos = M.layout?.[dd.id];
    if (!cy) { cy = buildCy(mcy, dd, pos); wire(cy); } else syncCy(cy, dd, pos);
    cy.nodes().forEach((x) => { const n = dd.nodes.find((m) => m.id === x.id()); x.toggleClass("infile", !!n && filesOfNode(n).includes(raw ?? "")); });
  });
  $effect(() => { void C.items; void C.files; void C.touched; if (cy && d) restyle(cy, d); });
  // Boxes whose code is on screen. Only boxes whose state changes are touched: any class change
  // redraws the diagram, and this runs on every scroll and edit.
  $effect(() => {
    const [lo, hi] = view;
    if (!cy || !d) return;
    for (const n of d.nodes) {
      const x = cy.getElementById(n.id), on = lo <= hi && ranges(n).some(([a, b]) => a <= hi && b >= lo);
      if (x.hasClass("inview") !== on) x.toggleClass("inview", on);
    }
  });

  // The box holding the line you're on: the tightest one, when boxes nest (a fn inside its type).
  // A box that links the whole file holds every line of it, so it's the fallback.
  const span = (n: DiagramNode, line: number) => {
    let best = Infinity;
    for (const w of (n.anchors ?? []).map(where)) {
      if (!w || w.file !== raw) continue;
      if (!w.line) best = Math.min(best, 1e9);
      else if (w.line <= line && line <= (w.end ?? w.line)) best = Math.min(best, (w.end ?? w.line) - w.line);
    }
    return best;
  };
  const hereIn = (dd: Diagram | null, line: number): DiagramNode | null => {
    if (!dd || !line) return null;
    let best: DiagramNode | null = null, bs = Infinity;
    for (const n of dd.nodes) { const s = span(n, line); if (s < bs) { best = n; bs = s; } }
    return best;
  };
  const here_ = $derived(hereIn(d, cursor));
  let hovering = false;
  // Only when the box changes (each cursor move gets here; a class change redraws the diagram).
  $effect(() => {
    const h = here_;
    if (!cy || !d) return;
    const was = cy.nodes(".here");
    if (!(h && was.length === 1 && was[0].id() === h.id)) {
      was.removeClass("here");
      if (h) cy.getElementById(h.id).addClass("here");
    }
    if (!hovering) foot = h ? `line ${cursor} · ${h.label}: ${tldr(h, h.explain)}` : "";
  });
  // Other diagrams with a box at this line get a dot in the list, and the list's button one.
  const elsewhere = $derived(new Set(ds.filter((x) => x.id !== d?.id && hereIn(x, cursor)).map((x) => x.id)));

  function wire(cy: Core) {
    const node = (id: string) => d?.nodes.find((m) => m.id === id);
    cy.on("mouseover", "node", (e) => { const n = node(e.target.id()); if (!n) return; hovering = true; foot = n.label + ": " + tldr(n, n.explain); onlines(ranges(n)); });
    cy.on("mouseout", "node", () => { hovering = false; const h = here_; foot = h ? `line ${cursor} · ${h.label}: ${tldr(h, h.explain)}` : ""; onlines([]); });
    cy.on("tap", "node", (e) => {
      const n = node(e.target.id());
      if (!n) return;
      const r = ranges(n)[0];
      if (r) return onjump(r[0]);
      const w = (n.anchors ?? []).map(where).find(Boolean);
      if (w) openFile(mapFile(w.file), w.line, w.end);
    });
  }

  function drag(e: PointerEvent) {
    if ((e.target as HTMLElement).closest("button, .menu")) return;
    // No text selection while dragging: the pointer crosses the code underneath.
    e.preventDefault();
    document.body.style.userSelect = "none";
    getSelection()?.removeAllRanges();
    const r = el.getBoundingClientRect(), p = pane().getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top;
    const { width, height } = want ?? r;
    const move = (ev: PointerEvent) => {
      // what you put is what is drawn: dragging past an edge and back doesn't lag
      want = { left: clamp(ev.clientX - p.left - dx, p.width - r.width), top: clamp(ev.clientY - p.top - dy, p.height - r.height), width, height };
      place();
    };
    const up = () => { removeEventListener("pointermove", move); removeEventListener("pointerup", up); document.body.style.userSelect = ""; if (want) keep(); cy?.resize(); };
    addEventListener("pointermove", move); addEventListener("pointerup", up);
  }
</script>

<div id="mini" bind:this={el} class:collapsed={folded} hidden={!d}>
  <div class="mhead" onpointerdown={drag} role="presentation">
    <!-- which diagram: its name, and a list of the others with a box in this file -->
    {#if d && ds.length > 1}
      <Menu floating value={d.id} options={ds.map((x) => x.id)} label={d.question} onpick={(id) => (chosen[path] = id)}
        text={(id) => nameOf({ id })} dot={(id) => elsewhere.has(id)}
        tip={(id) => ds.find((x) => x.id === id)?.question + (elsewhere.has(id) ? " (has a box at this line)" : "")} />
    {:else}<span class="mtitle" title={d?.question}>{nameOf(d)}</span>{/if}
    <span class="grow"></span>
    <IconButton label={folded ? "Unfold" : "Fold"} onclick={fold}><path d={folded ? "M4.5 10.5l4-4 4 4" : "M4.5 6.5l4 4 4-4"} /></IconButton>
  </div>
  <div class="mcy" bind:this={mcy}></div>
  <div class="mfoot">{foot}</div>
</div>
