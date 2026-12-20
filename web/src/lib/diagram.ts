// Drawing the agents' diagrams with Cytoscape. A diagram is built once per container and then
// updated in place: when only what's changing moves, boxes are restyled; when the diagram itself
// changes, boxes are added, removed or relabeled without tearing the view down.

import cytoscape, { type Core, type ElementDefinition, type NodeSingular } from "cytoscape";
import type { Diagram } from "./types";
import { byId, nodeState } from "./state.svelte";
import { applyElkLayout, cachedElkLayout, computeElkLayout, layoutCacheKey, unrouteNodeEdges } from "./elk-layout";

const css = (v: string) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
const PAL = ["#2b7bd6", "#d9622b", "#2a9d6f", "#a35bd1", "#c79a1c", "#d1477a", "#3a9fb5", "#7a8a2a"];

// Classes for what's changing right now: dashed amber when its code changed, glowing while the
// agent edits it.
const stateClasses = (d: Diagram, id: string) => {
  const n = d.nodes.find((x) => x.id === id);
  if (!n) return { unc: false, live: false, rev: false, added: false, imp: false };
  return nodeState(n, d.id);
};

export function elements(d: Diagram): ElementDefinition[] {
  const els: ElementDefinition[] = [];
  for (const n of d.nodes) {
    const ns = nodeState(n, d.id);
    const cls = [n.zone ? "zone" : n.outside ? "outside" : "part", n.focus && "focus", n.total && "total", n.carries && "carries",
      (n.start || n.end) && "terminal", n.detail && byId(n.detail) && "zoomable", ns.rev && "rev", ns.added && "added", !ns.rev && !ns.added && ns.imp && "imp", ns.live && "live", ns.unc && "unc"].filter(Boolean).join(" ");
    els.push({ data: { id: n.id, label: n.label + (n.detail && byId(n.detail) ? "  ⤢" : ""), parent: n.in }, classes: cls });
  }
  // Labels where they can't collide: by the source if it's the only edge leaving it, else by
  // the target if it's the only one arriving, else in the middle. Dataflow arrows take the
  // color of the box they leave, so each can be followed by eye.
  const flows = d.edges.filter((e) => !e.next), outN = (id: string) => flows.filter((e) => e.from === id).length, inN = (id: string) => flows.filter((e) => e.to === id).length;
  const srcs = [...new Set(d.edges.map((e) => e.from))], df = d.kind === "dataflow";
  d.edges.forEach((e, i) => els.push({
    data: { id: "e" + i, source: e.from, target: e.to, label: e.next ? "↻ " + e.label : e.label,
      pos: df || e.next ? "mid" : outN(e.from) === 1 ? "src" : inN(e.to) === 1 ? "tgt" : "mid", c: df ? PAL[srcs.indexOf(e.from) % PAL.length] : "" },
    classes: (e.next ? "edge next" : "edge") + (df ? " colored" : ""),
  }));
  // Reads and writes of a carried state go to many boxes: faint until a box is hovered.
  const carried = new Set(d.nodes.filter((n) => n.carries).map((n) => n.id));
  if (d.kind === "loop") {
    const first = d.nodes.find((n) => !n.zone && !n.outside && !n.carries && !n.start && !n.end)?.id;
    for (const el of els) if (el.data.source && (carried.has(el.data.source) || carried.has(el.data.target!) || (el.classes!.includes("next") && el.data.target !== first))) el.classes += " aux";
  } else if (df) for (const el of els) if (el.data.source && carried.has(el.data.source) && !el.classes!.includes("next")) el.classes += " aux";
  // Loops and pipelines read in node order: links keep that order top to bottom. In a pipeline each
  // step needs the one before, so its links are drawn; in a loop they only hold the layout.
  if (d.kind === "pipeline" || d.kind === "loop") {
    const steps = d.nodes.filter((n) => !n.zone && !n.outside && !(d.kind === "loop" && n.carries));
    for (let i = 1; i < steps.length; i++)
      if (!d.edges.some((e) => !e.next && e.from === steps[i - 1].id && e.to === steps[i].id))
        els.push({ data: { id: "o" + i, source: steps[i - 1].id, target: steps[i].id }, classes: d.kind === "pipeline" ? "order step" : "order" });
  }
  if (d.kind === "pipeline" || d.kind === "loop") for (const el of els) if (el.data.source && !el.classes!.includes("next")) el.classes += " flow";
  return els;
}

export function style(): any[] {
  const ink = css("--fg"), soft = css("--muted"), bg = css("--bg"), panel = css("--card"), line = css("--line"), sig = css("--hot"), data = css("--accent"), warn = css("--warn"), rev = css("--rev"), add = css("--add");
  const font = "JetBrains Mono, monospace";
  return [
    { selector: "node", style: { shape: "round-rectangle", "z-index-compare": "manual", "z-index": 1, label: "data(label)", "font-family": font, "font-size": 13, color: ink,
      "text-wrap": "wrap", "text-max-width": 170, "text-valign": "center", "text-halign": "center", width: "label", height: "label", padding: 12,
      "background-color": panel, "border-width": 1.3, "border-color": ink, "transition-property": "border-color, border-width, background-color, underlay-opacity", "transition-duration": 250 } },
    { selector: "node.zone", style: { "z-index-compare": "manual", "z-index": 0, "text-valign": "top", "text-halign": "center", "text-margin-y": -6, "font-weight": 700, "font-size": 12,
      "text-background-color": bg, "text-background-shape": "roundrectangle", "text-background-opacity": 0.94, "text-background-padding": 3,
      "border-style": "dashed", "border-color": soft, "border-opacity": 0.65, "background-opacity": 0.28, "background-color": line, padding: 24 } },
    { selector: "node.outside", style: { "border-width": 0, "background-opacity": 0, color: soft, "font-style": "italic" } },
    { selector: "node.terminal", style: { shape: "ellipse", "background-color": ink, color: panel, "border-width": 0, padding: 14, "font-weight": 700 } },
    { selector: "node.carries", style: { shape: "cut-rectangle", "border-style": "dashed", "border-color": data, "border-width": 2, color: data, "background-color": data, "background-opacity": 0.06 } },
    { selector: "node.total", style: { shape: "barrel", "background-color": data, "background-opacity": 0.12, "border-color": data, "border-width": 2, "font-weight": 700 } },
    { selector: "node.zoomable", style: { "border-color": data, "border-width": 1.8 } },
    { selector: "node.focus", style: { "border-color": sig, "border-width": 2.4, "background-color": sig, "background-opacity": 0.12, "font-weight": 700 } },
    { selector: "node.rev", style: { "border-color": rev, "border-width": 2.6, "background-color": rev, "background-opacity": 0.12 } },
    { selector: "node.added", style: { "border-color": add, "border-width": 2.6, "background-color": add, "background-opacity": 0.12 } },
    // Uses what the review changed: a faint ring of the same color, the change's reach.
    { selector: "node.imp", style: { "border-color": rev, "border-style": "dashed", "border-width": 1.8, "background-color": rev, "background-opacity": 0.04 } },
    { selector: "node.unc", style: { "border-style": "dashed", "border-color": warn, "border-width": 2.4 } },
    { selector: "node.live", style: { "border-color": sig, "border-width": 3, "underlay-color": sig, "underlay-opacity": 0.3, "underlay-padding": 9 } },
    { selector: "node.picked", style: { "border-color": data, "border-width": 3 } },
    { selector: "node.infile", style: { "border-color": data, "border-width": 2, "background-color": data, "background-opacity": 0.07 } },
    { selector: "node.inview", style: { "border-color": data, "border-width": 3.5, "background-opacity": 0.18, "underlay-color": data, "underlay-opacity": 0.22, "underlay-padding": 8 } },
    // The box holding the line you're on in the code.
    { selector: "node.here", style: { "border-color": data, "border-width": 3.5, "background-color": data, "background-opacity": 0.24, "underlay-color": data, "underlay-opacity": 0.3, "underlay-padding": 9 } },
    { selector: "edge", style: { "z-index-compare": "manual", "z-index": 2, width: 1.4, "line-color": soft, "line-opacity": 0.72, "target-arrow-color": soft, "target-arrow-shape": "triangle", "arrow-scale": 0.85,
      "curve-style": "bezier", "control-point-step-size": 52, label: "data(label)", "font-family": font, "font-size": 11.5, color: data,
      "text-background-color": bg, "text-background-shape": "roundrectangle", "text-background-opacity": 0.96, "text-background-padding": 3,
      "text-border-width": 1, "text-border-color": line, "text-border-opacity": 0.9, "text-wrap": "wrap", "text-max-width": 140 } },
    { selector: "edge.flow", style: { "curve-style": "taxi", "taxi-direction": "downward", "taxi-turn": "70%", "taxi-turn-min-distance": 18 } },
    { selector: 'edge.flow[pos="src"]', style: { label: "", "source-label": "data(label)", "source-text-offset": 42 } },
    { selector: 'edge.flow[pos="tgt"]', style: { label: "", "target-label": "data(label)", "target-text-offset": 42 } },
    { selector: "edge.order", style: { visibility: "hidden" } },
    { selector: "edge.order.step", style: { visibility: "visible" } },
    { selector: "edge.next", style: { "line-style": "dashed", "line-dash-pattern": [6, 4], "curve-style": "unbundled-bezier", "control-point-distances": [240], "control-point-weights": [0.5],
      color: data, "line-color": data, "target-arrow-color": data, "font-weight": 700 } },
    { selector: "edge.colored", style: { "line-color": "data(c)", "target-arrow-color": "data(c)", color: "data(c)", width: 1.7, opacity: 0.85, "curve-style": "bezier", "control-point-step-size": 60 } },
    { selector: "edge.routed", style: { "curve-style": "round-segments", "edge-distances": "node-position", "segment-weights": "data(sw)", "segment-distances": "data(sd)", "segment-radii": 12,
      "source-endpoint": "data(sep)", "target-endpoint": "data(tep)", label: "data(label)", "source-label": "", "target-label": "", "text-margin-x": "data(lx)", "text-margin-y": "data(ly)" } },
    { selector: "edge.routed-straight", style: { "curve-style": "straight", "source-endpoint": "data(sep)", "target-endpoint": "data(tep)",
      label: "data(label)", "source-label": "", "target-label": "", "text-margin-x": "data(lx)", "text-margin-y": "data(ly)" } },
    { selector: "edge.placed-label", style: { "text-margin-x": "data(lx)", "text-margin-y": "data(ly)", "font-size": 10.5, "text-max-width": 120 } },
    { selector: "edge.aux", style: { opacity: 0.12, label: "", "source-label": "", "target-label": "", "curve-style": "bezier", "control-point-step-size": 36 } },
    { selector: "edge.aux.aux-bus", style: { "curve-style": "round-segments", "edge-distances": "node-position", "segment-weights": "data(sw)", "segment-distances": "data(sd)", "segment-radii": 10,
      "source-endpoint": "data(sep)", "target-endpoint": "data(tep)", "text-margin-x": "data(lx)", "text-margin-y": "data(ly)" } },
    { selector: "edge.aux.next", style: { "curve-style": "unbundled-bezier", "control-point-distances": [120], "control-point-weights": [0.5] } },
    { selector: "edge.aux.hl", style: { opacity: 1, label: "data(label)" } },
    { selector: "edge.hl", style: { "line-color": data, "line-opacity": 1, "target-arrow-color": data, width: 2.2, opacity: 1, "z-index": 10 } },
    { selector: ".faded", style: { opacity: 0.2 } },
  ];
}

export function legend(cy: Core) {
  // Items marked help explain how to use the map, and show only with the hints on (F1).
  const has = (sel: string) => cy.$(sel).nonempty(), items: { cls: string; text: string; help?: boolean }[] = [];
  const sw = (cls: string, text: string, help = false) => items.push({ cls, text, help });
  if (has("node.terminal")) sw("terminal", "start / end");
  if (has("node.focus")) sw("focus", "what this diagram is about", true);
  if (has("node.carries")) sw("carries", "kept for the next round");
  if (has("node.total")) sw("total", "shared total, many parts add in");
  if (has("node.zoomable")) sw("zoomable", "⤢ double-click to go in", true);
  if (has("edge.next")) sw("next", "↻ used in the next round");
  if (has("node.rev")) sw("rev", "changed in this review");
  if (has("node.added")) sw("added", "new in this review");
  if (has("node.imp")) sw("imp", "uses what changed");
  if (has("node.unc")) sw("unc", "its code changed, not committed");
  if (has("node.live")) sw("live", "the agent is changing it now");
  return items;
}

// Fit a diagram to its pane, but never bigger than life size: labels stay the size of the text
// around them, and a small diagram sits centered instead of blown up.
export function fitCapped(cy: Core, pad = 30) {
  cy.fit(undefined, pad);
  if (cy.zoom() > 1) { cy.zoom(1); cy.center(); }
}

function layout(cy: Core, d: Diagram, positions?: Record<string, { x: number; y: number }>, fit = true) {
  const key = layoutCacheKey(cy, shapeKey(d));
  const run = ((cy.scratch("_layoutRun") as number) ?? 0) + 1;
  cy.scratch("_layoutRun", run);
  const finish = (res: Awaited<ReturnType<typeof computeElkLayout>>) => {
    if (cy.destroyed() || cy.scratch("_layoutRun") !== run) return;
    applyElkLayout(cy, d, res, positions);
    const el = cy.container();
    if (el && el.style.visibility === "hidden") el.style.visibility = "";
    if (fit) {
      cy.minZoom(0.1);
      fitCapped(cy);
      cy.minZoom(Math.min(cy.zoom() * 0.85, 1));
    }
  };
  const hit = cachedElkLayout(key);
  if (hit) {
    finish(hit);
    return;
  }
  const el = cy.container();
  if (el) el.style.visibility = "hidden";
  computeElkLayout(cy, d, key).then(finish, (err) => {
    console.error("ELK layout failed:", err);
    if (el && el.style.visibility === "hidden") el.style.visibility = "";
  });
}

// The library draws each box and label once into a bitmap at a few zoom steps (powers of two) and
// stretches the nearest one in between, refining it over the next frames: blurry at some zoom
// levels, and slow, since every zoom starts that work again. Our diagrams are a few dozen boxes,
// so draw everything directly, at the screen's own resolution, every frame: always sharp.
function drawDirect(cy: Core) {
  const r = (cy as any).renderer?.();
  if (!r?.data) return;
  for (const c of [r.data.eleTxrCache, r.data.lblTxrCache, r.data.slbTxrCache, r.data.tlbTxrCache]) if (c) c.getElement = () => null;
  if (r.data.lyrTxrCache) r.data.lyrTxrCache.getLayers = () => null;
}

// Fit the canvas to its container and draw it right away, before the browser paints: resizing a
// canvas clears it, and waiting for the library's next frame shows that blank (the flicker while
// a panel is dragged wider or narrower).
export function resizeNow(cy: Core, then?: () => void) {
  if (cy.destroyed()) return;
  cy.resize();
  then?.();
  const r = (cy as any).renderer?.();
  if (r?.render) { r.requestedFrame = false; r.render(r.renderOptions ?? {}); }
}

// A diagram in a container. Refits when the container changes size, until you zoom or pan it.
export function buildCy(container: HTMLElement, d: Diagram, positions?: Record<string, { x: number; y: number }>) {
  // No selecting (Shift+click, box select): Shift is for lining boxes up (snapWhileDragging), and
  // the picked box is cockpit's own ("picked" class).
  const cy = cytoscape({ container, elements: elements(d), minZoom: 0.2, maxZoom: 2.5, style: style(), userZoomingEnabled: false, boxSelectionEnabled: false, autounselectify: true });
  drawDirect(cy);
  // Scroll to zoom, at a steady rate: about 20% per mouse-wheel notch, smooth on a trackpad. The
  // library's own wheel zoom guesses the device and gives a mouse wheel ~1.4% per notch.
  container.addEventListener("wheel", (e) => {
    if (cy.destroyed()) return;
    e.preventDefault();
    const px = Math.max(-300, Math.min(300, e.deltaMode === 1 ? e.deltaY * 33 : e.deltaMode === 2 ? e.deltaY * 400 : e.deltaY));
    const r = container.getBoundingClientRect();
    cy.zoom({ level: cy.zoom() * Math.exp(-px * (e.ctrlKey ? 0.01 : 0.002)), renderedPosition: { x: e.clientX - r.left, y: e.clientY - r.top } });
  }, { passive: false });
  cy.scratch("_shape", shapeKey(d)); cy.scratch("_id", d.id);
  layout(cy, d, positions, true);
  cy.scratch("_manual", false);
  const mark = () => cy.scratch("_manual", true);
  container.addEventListener("wheel", mark, { passive: true });
  cy.on("dragpan pinchzoom", mark);
  // Every size change, in the same frame (a hidden container, 0 wide, is left alone).
  const ro = new ResizeObserver(() => {
    if (cy.destroyed()) return ro.disconnect();
    if (!container.clientWidth || !container.clientHeight) return;
    resizeNow(cy, () => { if (!cy.scratch("_manual") && !cy.scratch("_hold")) fitCapped(cy); });
  });
  ro.observe(container);
  // The library remembers where its box is on screen: measure again whenever the mouse comes in.
  container.addEventListener("mouseenter", () => { if (!cy.destroyed()) cy.resize(); });
  cy.on("destroy", () => { ro.disconnect(); container.removeEventListener("wheel", mark); });
  return cy;
}

// What decides the layout: the boxes, their nesting and the arrows. Labels can change in place.
const shapeKey = (d: Diagram) => JSON.stringify([d.kind, d.nodes.map((n) => [n.id, n.in ?? "", !!n.carries, !!n.zone]), d.edges.map((e) => [e.from, e.to, !!e.next])]);

// Bring a drawn diagram up to date without tearing it down.
//   same diagram, same shape: relabel and restyle boxes in place
//   new diagram or new shape: swap the elements and lay them out again, in the same view
export function syncCy(cy: Core, d: Diagram, positions?: Record<string, { x: number; y: number }>) {
  const key = shapeKey(d);
  const els = elements(d);
  if (cy.scratch("_shape") === key && cy.scratch("_id") === d.id) {
    cy.batch(() => {
      for (const el of els) {
        const x = cy.getElementById(el.data.id!);
        if (x.empty()) continue;
        if (x.data("label") !== el.data.label) x.data("label", el.data.label);
        if (el.data.c !== undefined && x.data("c") !== el.data.c) x.data("c", el.data.c);
        // Classes the page adds on top (picked, in this file, on screen, ELK routes) stay.
        const keep = ["picked", "infile", "inview", "here", "routed", "routed-straight", "placed-label", "aux-bus"].filter((c) => x.hasClass(c)).map((c) => " " + c).join("");
        const cls = (el.classes ?? "") + keep;
        if ((x.classes() as unknown as string[]).join(" ") !== cls.trim()) x.classes(cls);
      }
    });
    return false;
  }
  const changedDiagram = cy.scratch("_id") !== d.id;
  cy.scratch("_shape", key); cy.scratch("_id", d.id);
  cy.batch(() => { cy.elements().remove(); cy.add(els); });
  if (changedDiagram) cy.scratch("_manual", false);
  layout(cy, d, positions, !cy.scratch("_manual"));
  return true;
}

// Only what's changing moved: toggle the live and changed classes.
export function restyle(cy: Core, d: Diagram) {
  cy.batch(() => {
    for (const n of d.nodes) {
      const ns = stateClasses(d, n.id), x = cy.getElementById(n.id);
      if (x.empty()) continue;
      x.toggleClass("live", ns.live).toggleClass("unc", ns.unc).toggleClass("rev", ns.rev).toggleClass("added", ns.added).toggleClass("imp", !ns.rev && !ns.added && ns.imp);
    }
  });
}

export function positionsOf(cy: Core) {
  const pos: Record<string, { x: number; y: number }> = {};
  cy.nodes().forEach((n) => { if (!n.isParent()) pos[n.id()] = { x: Math.round(n.position("x")), y: Math.round(n.position("y")) }; });
  return pos;
}

// Lay the boxes out again (after "reset layout") and fit.
export function relayout(cy: Core, d: Diagram, positions?: Record<string, { x: number; y: number }>) {
  layout(cy, d, positions, true);
}

// ---- placing boxes by hand ------------------------------------------------------------

// Guides to draw while a box is dragged: where it lines up with another box, in screen pixels
// within the diagram's container.
export type Guides = { x: number | null; y: number | null };

// A box goes where you drag it. With Shift held, it lines up: its center snaps to the center line
// of any other box within a few pixels (so an arrow between them runs straight), and the line it
// snapped to shows as a guide. Shift is read off each move of the mouse, so it can be pressed or
// let go mid-drag.

export function snapWhileDragging(cy: Core, onGuides: (g: Guides | null) => void) {
  const SNAP = 7; // screen pixels
  let raw: { x: number; y: number } | null = null, last = { x: 0, y: 0 };
  let xs: number[] = [], ys: number[] = [];
  const at = (n: NodeSingular) => ({ x: n.position("x"), y: n.position("y") });
  cy.on("grab", "node", (e) => {
    const n = e.target as NodeSingular;
    if (n.isParent()) { raw = null; return; }
    raw = at(n); last = at(n);
    const others = cy.nodes().not(n).toArray().map((o) => o as NodeSingular).filter((o) => !o.isParent() && o.visible());
    xs = others.map((o) => o.position("x")); ys = others.map((o) => o.position("y"));
  });
  cy.on("drag", "node", (e) => {
    const n = e.target as NodeSingular;
    if (!raw || n.isParent() || cy.nodes(":grabbed").length > 1) return;
    unrouteNodeEdges(n);
    const p = at(n);
    raw.x += p.x - last.x; raw.y += p.y - last.y; // where the mouse puts it, before snapping
    let x = raw.x, y = raw.y;
    let gx: number | null = null, gy: number | null = null;
    if ((e.originalEvent as MouseEvent | undefined)?.shiftKey) {
      const tol = SNAP / cy.zoom();
      const near = (v: number, list: number[]) => list.reduce<number | null>((b, c) => (Math.abs(c - v) <= tol && (b === null || Math.abs(c - v) < Math.abs(b - v)) ? c : b), null);
      const sx = near(x, xs), sy = near(y, ys);
      if (sx !== null) { x = sx; gx = sx; }
      if (sy !== null) { y = sy; gy = sy; }
    }
    if (x !== p.x || y !== p.y) n.position({ x, y });
    last = { x, y };
    const z = cy.zoom(), pan = cy.pan();
    onGuides(gx === null && gy === null ? null : { x: gx === null ? null : gx * z + pan.x, y: gy === null ? null : gy * z + pan.y });
  });
  // Let go: no guides. Also on the window's own mouse-up, in case the library misses the release.
  const end = () => { raw = null; onGuides(null); };
  cy.on("free dragfree", "node", end);
  addEventListener("pointerup", end, true);
  cy.on("destroy", () => removeEventListener("pointerup", end, true));
}

// Arrow keys move the picked box: 1 pixel, or 10 with Shift.
export function nudge(cy: Core, id: string, key: string, big: boolean) {
  const n = cy.getElementById(id) as NodeSingular;
  const step = big ? 10 : 1;
  const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[key];
  if (!d || !n.length || n.isParent()) return false;
  unrouteNodeEdges(n);
  n.position({ x: n.position("x") + d[0], y: n.position("y") + d[1] });
  return true;
}
