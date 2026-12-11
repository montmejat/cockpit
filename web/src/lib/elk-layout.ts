// Orthogonal graph layout and edge routing powered by ELK (elkjs).
// Computes collision-free node positions, distributed attachment ports, orthogonal edge
// polylines (simplified for Cytoscape `segments`), and non-overlapping edge label positions.

import ELK, { type ElkExtendedEdge, type ElkNode } from "elkjs/lib/elk.bundled.js";
import type { Core, EdgeSingular, NodeSingular } from "cytoscape";
import type { Diagram } from "./types";

const elk = new ELK();

export interface Pt { x: number; y: number }

export interface EdgeRoute {
  start: Pt;
  end: Pt;
  bends: Pt[];
  labelCenter: Pt | null;
}

export interface ElkResult {
  nodes: Record<string, Pt>;
  edges: Record<string, EdgeRoute>;
}

// Cache by shape + measured node sizes so switching back to a diagram (or opening it in
// MiniMap) is synchronous and flicker-free.
const cache = new Map<string, ElkResult>();

// Measure wrapped edge label dimensions matching Cytoscape's 11.5px JetBrains Mono pill.
let measureCtx: CanvasRenderingContext2D | null = null;
function measureLabel(text: string, maxW = 140): { width: number; height: number } {
  if (!text) return { width: 0, height: 0 };
  if (!measureCtx && typeof document !== "undefined") {
    measureCtx = document.createElement("canvas").getContext("2d");
  }
  if (!measureCtx) {
    const lines = Math.max(1, Math.ceil((text.length * 7) / maxW));
    return { width: Math.min(maxW, text.length * 7) + 12, height: lines * 15 + 10 };
  }
  measureCtx.font = "11.5px 'JetBrains Mono', monospace";
  const words = text.split(/\s+/);
  let lines = 1, lineW = 0, maxLine = 0;
  const spaceW = measureCtx.measureText(" ").width;
  for (const word of words) {
    const w = measureCtx.measureText(word).width;
    if (lineW > 0 && lineW + spaceW + w > maxW) {
      maxLine = Math.max(maxLine, lineW);
      lines++;
      lineW = w;
    } else {
      lineW = lineW > 0 ? lineW + spaceW + w : w;
    }
  }
  maxLine = Math.max(maxLine, lineW);
  return { width: Math.ceil(Math.min(maxW, maxLine)) + 14, height: lines * 15 + 10 };
}

// Remove near-duplicate and collinear intermediate points so Cytoscape's segment-radii
// draws clean 90-degree rounded corners without micro-jogs.
function simplifyPolyline(pts: Pt[]): Pt[] {
  const dedup: Pt[] = [];
  for (const p of pts) {
    const prev = dedup[dedup.length - 1];
    if (!prev || Math.hypot(p.x - prev.x, p.y - prev.y) > 1.5) dedup.push(p);
  }
  if (dedup.length <= 2) return dedup;
  const out: Pt[] = [dedup[0]];
  for (let i = 1; i < dedup.length - 1; i++) {
    const a = out[out.length - 1], b = dedup[i], c = dedup[i + 1];
    const ac = Math.hypot(c.x - a.x, c.y - a.y);
    if (ac < 1e-3) continue;
    const dist = Math.abs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)) / ac;
    if (dist > 1.5) out.push(b);
  }
  out.push(dedup[dedup.length - 1]);
  return out;
}

export function layoutCacheKey(cy: Core, shapeKey: string): string {
  const sizes: string[] = [];
  cy.nodes().forEach((n: NodeSingular) => {
    if (!n.isParent()) sizes.push(`${n.id()}:${Math.round(n.outerWidth())}x${Math.round(n.outerHeight())}`);
  });
  return shapeKey + "|" + sizes.join(",");
}

export function cachedElkLayout(key: string): ElkResult | undefined {
  return cache.get(key);
}

export async function computeElkLayout(cy: Core, d: Diagram, key: string): Promise<ElkResult> {
  const hit = cache.get(key);
  if (hit) return hit;

  const isLoop = d.kind === "loop";
  const isDf = d.kind === "dataflow";
  const isPipe = d.kind === "pipeline";
  const isZones = d.kind === "zones";

  // In a loop diagram, `carries` nodes sit beside the loop (their many read/write edges are
  // faint `.aux` edges revealed on hover), so exclude them from the main ELK graph.
  const excluded = new Set<string>(isLoop ? d.nodes.filter((n) => n.carries).map((n) => n.id) : []);

  const elkNodes = new Map<string, ElkNode>();
  const roots: ElkNode[] = [];

  for (const n of d.nodes) {
    if (excluded.has(n.id)) continue;
    const cn = cy.getElementById(n.id) as NodeSingular;
    if (n.zone) {
      elkNodes.set(n.id, {
        id: n.id,
        children: [],
        layoutOptions: {
          "elk.padding": "[top=40,left=26,bottom=26,right=26]",
        },
      });
    } else {
      const w = Math.max(40, Math.ceil(cn.nonempty() ? cn.outerWidth() : 120));
      const h = Math.max(28, Math.ceil(cn.nonempty() ? cn.outerHeight() : 42));
      elkNodes.set(n.id, { id: n.id, width: w, height: h });
    }
  }

  for (const n of d.nodes) {
    if (excluded.has(n.id)) continue;
    const en = elkNodes.get(n.id)!;
    if (n.in && elkNodes.has(n.in) && elkNodes.get(n.in)!.children) {
      elkNodes.get(n.in)!.children!.push(en);
    } else {
      roots.push(en);
    }
  }

  // For `zones` diagrams, compute the macro zone-to-zone BFS rank starting from the first
  // declared zone/node so sibling zones with bidirectional edges (e.g. client ↔ off-cascade ↔
  // RT thread ↔ plant) stay in true topological chain order instead of flipping over each other.
  const zoneRank = new Map<string, number>();
  const groupOf = new Map<string, string>();
  if (isZones) {
    const groups: string[] = [];
    for (const n of d.nodes) {
      if (n.zone || excluded.has(n.id)) continue;
      const g = n.in ?? n.id;
      groupOf.set(n.id, g);
      if (!groups.includes(g)) groups.push(g);
    }
    const adj = new Map<string, Set<string>>(groups.map((g) => [g, new Set()]));
    for (const e of d.edges) {
      const a = groupOf.get(e.from), b = groupOf.get(e.to);
      if (a && b && a !== b) { adj.get(a)!.add(b); adj.get(b)!.add(a); }
    }
    for (const start of groups) {
      if (zoneRank.has(start)) continue;
      zoneRank.set(start, zoneRank.size ? Math.max(...zoneRank.values()) + 1 : 0);
      const q = [start];
      while (q.length) {
        const cur = q.shift()!;
        for (const nxt of adj.get(cur)!) {
          if (!zoneRank.has(nxt)) { zoneRank.set(nxt, zoneRank.get(cur)! + 1); q.push(nxt); }
        }
      }
    }
  }

  // Only include edges whose endpoints are in the ELK graph and that aren't hidden `.aux`
  // edges (so faint hover-only edges don't bloat the layout).
  const elkEdges: ElkExtendedEdge[] = [];
  cy.edges().forEach((ce: EdgeSingular) => {
    const src = ce.source().id(), tgt = ce.target().id();
    if (!elkNodes.has(src) || !elkNodes.has(tgt) || src === tgt) return;
    if (ce.hasClass("aux")) return;
    const label = ce.hasClass("order") || isZones ? "" : String(ce.data("label") ?? "");
    const dim = label ? measureLabel(label) : null;
    const flip = isZones && (zoneRank.get(groupOf.get(src) ?? "") ?? 0) > (zoneRank.get(groupOf.get(tgt) ?? "") ?? 0);
    elkEdges.push({
      id: ce.id(),
      sources: [flip ? tgt : src],
      targets: [flip ? src : tgt],
      ...(dim ? { labels: [{ text: label, width: dim.width, height: dim.height }] } : {}),
    });
  });

  const graph: ElkNode = {
    id: "root",
    layoutOptions: {
      "elk.algorithm": "layered",
      "elk.direction": "DOWN",
      "elk.hierarchyHandling": "INCLUDE_CHILDREN",
      "elk.edgeRouting": isZones ? "POLYLINE" : "ORTHOGONAL",
      "elk.layered.crossingMinimization.strategy": "LAYER_SWEEP",
      "elk.layered.nodePlacement.strategy": "NETWORK_SIMPLEX",
      "elk.layered.cycleBreaking.strategy": "MODEL_ORDER",
      "elk.layered.thoroughness": "20",
      "elk.layered.considerModelOrder.strategy": isPipe || isLoop ? "NODES_AND_EDGES" : "NONE",
      "elk.spacing.nodeNode": isDf ? "56" : isZones ? "96" : "44",
      "elk.spacing.edgeNode": isDf ? "32" : "26",
      "elk.spacing.edgeEdge": isDf ? "22" : "18",
      "elk.layered.spacing.nodeNodeBetweenLayers": isDf ? "68" : isZones ? "180" : "56",
      "elk.layered.spacing.edgeNodeBetweenLayers": isDf ? "30" : "24",
      "elk.layered.spacing.edgeEdgeBetweenLayers": isDf ? "22" : "18",
      "elk.spacing.edgeLabel": "6",
      "elk.edgeLabels.placement": "CENTER",
      "elk.layered.mergeEdges": "false",
      "elk.separateConnectedComponents": "true",
      "elk.spacing.componentComponent": "48",
    },
    children: roots,
    edges: elkEdges,
  };

  const laid = await elk.layout(graph);

  // Collect global offsets for every container and centers for every leaf node.
  const offsets = new Map<string, Pt>();
  const nodes: Record<string, Pt> = {};
  const allEdges: { edge: ElkExtendedEdge; parentId: string }[] = [];

  const walk = (node: ElkNode, ox: number, oy: number) => {
    const nx = ox + (node.x ?? 0);
    const ny = oy + (node.y ?? 0);
    offsets.set(node.id, { x: nx, y: ny });
    if (node.edges) {
      for (const e of node.edges) allEdges.push({ edge: e, parentId: node.id });
    }
    if (node.children && node.children.length > 0) {
      for (const ch of node.children) walk(ch, nx, ny);
    } else if (node.id !== "root") {
      nodes[node.id] = {
        x: Math.round(nx + (node.width ?? 0) / 2),
        y: Math.round(ny + (node.height ?? 0) / 2),
      };
    }
  };
  walk(laid, 0, 0);

  // Extract orthogonal routes and collision-free label centers in global coordinates.
  const edges: Record<string, EdgeRoute> = {};
  for (const { edge, parentId } of allEdges) {
    const sec = edge.sections?.[0];
    if (!sec) continue;
    const off = offsets.get(edge.container ?? parentId) ?? { x: 0, y: 0 };
    const rawPts: Pt[] = [
      { x: off.x + sec.startPoint.x, y: off.y + sec.startPoint.y },
      ...(sec.bendPoints ?? []).map((p) => ({ x: off.x + p.x, y: off.y + p.y })),
      { x: off.x + sec.endPoint.x, y: off.y + sec.endPoint.y },
    ];
    const pts = simplifyPolyline(rawPts);
    const lbl = edge.labels?.[0];
    const labelCenter =
      lbl && lbl.x != null && lbl.y != null && lbl.width != null && lbl.height != null
        ? { x: off.x + lbl.x + lbl.width / 2, y: off.y + lbl.y + lbl.height / 2 }
        : null;
    edges[edge.id] = {
      start: pts[0],
      end: pts[pts.length - 1],
      bends: pts.slice(1, -1),
      labelCenter,
    };
  }

  const result: ElkResult = { nodes, edges };
  // Keep cache bounded so long sessions don't accumulate stale entries.
  if (cache.size > 60) cache.clear();
  cache.set(key, result);
  return result;
}

// Apply ELK node positions and orthogonal edge routes to a Cytoscape instance.
// If `positions` (saved manual overrides) are provided, any edge whose endpoints were moved
// away from ELK's positions falls back to Cytoscape's default curve style instead of keeping
// stale bend points.
export function applyElkLayout(
  cy: Core,
  d: Diagram,
  res: ElkResult,
  positions?: Record<string, Pt>,
) {
  const labelQueue: { e: EdgeSingular; center: Pt }[] = [];
  cy.batch(() => {
    // 1. Place all leaf nodes from ELK.
    cy.nodes().forEach((n: NodeSingular) => {
      if (n.isParent()) return;
      const p = res.nodes[n.id()];
      if (p) n.position(p);
    });

    // 2. For loop diagrams, place carried-state nodes at the top of a clean vertical bus
    // beside the loop so every read/write is a horizontal branch at its step's own height.
    if (d.kind === "loop") {
      const bb = cy.nodes().not(".carries").boundingBox({});
      cy.nodes(".carries").forEach((n: NodeSingular, i: number) => {
        const nbrs = n.connectedEdges(".aux").not(".next").connectedNodes().not(".carries").filter((x: NodeSingular) => !x.isParent());
        let topY = bb.y1 + bb.h / 2;
        if (nbrs.nonempty()) {
          topY = Infinity;
          nbrs.forEach((x: NodeSingular) => { topY = Math.min(topY, x.position("y")); });
        }
        n.position({ x: Math.round(bb.x2 + 270 + i * 190), y: Math.round(topY - 68) });
      });
    }

    // 3. Apply any saved manual positions on top.
    if (positions) {
      cy.nodes().forEach((n: NodeSingular) => {
        if (!n.isParent() && positions[n.id()]) n.position(positions[n.id()]);
      });
    }

    // 4. Apply ELK's orthogonal routes + distributed ports to every unmoved edge.
    const moved = (id: string): boolean => {
      if (!positions?.[id] || !res.nodes[id]) return false;
      return Math.hypot(positions[id].x - res.nodes[id].x, positions[id].y - res.nodes[id].y) > 2;
    };

    const isZones = d.kind === "zones";

    cy.edges().forEach((e: EdgeSingular) => {
      e.removeClass("routed routed-straight placed-label aux-bus");
      // Architectural `zones` diagrams stay clean with smooth direct curves instead of
      // multi-bend orthogonal wire harnesses; labels are placed along each curve below.
      if (isZones) return;
      const route = res.edges[e.id()];
      if (!route) return;
      const srcId = e.source().id(), tgtId = e.target().id();
      if (moved(srcId) || moved(tgtId)) return;

      const sPos = e.source().position(), tPos = e.target().position();
      const sep = `${Math.round(route.start.x - sPos.x)}px ${Math.round(route.start.y - sPos.y)}px`;
      const tep = `${Math.round(route.end.x - tPos.x)}px ${Math.round(route.end.y - tPos.y)}px`;

      if (route.bends.length > 0) {
        const dx = tPos.x - sPos.x, dy = tPos.y - sPos.y;
        const len2 = dx * dx + dy * dy, len = Math.sqrt(len2);
        if (len < 1) return;
        const sw: number[] = [], sd: number[] = [];
        for (const p of route.bends) {
          const rx = p.x - sPos.x, ry = p.y - sPos.y;
          sw.push((rx * dx + ry * dy) / len2);
          sd.push((rx * -dy + ry * dx) / len);
        }
        e.data({ sw, sd, sep, tep, lx: 0, ly: 0 });
        e.addClass("routed");
      } else {
        e.data({ sep, tep, lx: 0, ly: 0 });
        e.addClass("routed-straight");
      }

      if (route.labelCenter) labelQueue.push({ e, center: route.labelCenter });
    });

    // 4b. Route `.aux` edges around carried-state nodes as clean horizontal branches
    // joining a single vertical bus rail into the bottom of the carried-state box.
    cy.nodes(".carries").forEach((car: NodeSingular) => {
      const auxEdges: EdgeSingular[] = [];
      car.connectedEdges(".aux").not(".next").forEach((e: EdgeSingular) => {
        if (!e.hasClass("routed") && !e.hasClass("routed-straight")) auxEdges.push(e);
      });
      if (auxEdges.length === 0) return;
      const cPos = car.position();
      const ch = Math.max(36, car.outerHeight());
      const railX = cPos.x;

      auxEdges.forEach((e) => {
        const fromCar = e.source().id() === car.id();
        const other = fromCar ? e.target() : e.source();
        const oPos = other.position();
        const ow = Math.max(60, other.outerWidth()), oh = Math.max(30, other.outerHeight());
        const same = auxEdges.filter((x) => x.source().id() === other.id() || x.target().id() === other.id());
        const pairIdx = same.indexOf(e);
        const yOff = same.length > 1 ? Math.round((pairIdx === 0 ? -1 : 1) * Math.min(13, oh * 0.32)) : 0;
        const yBranch = oPos.y + yOff;

        const sideRight = railX >= oPos.x;
        const othEpX = Math.round((sideRight ? 1 : -1) * (ow / 2));
        const othEpY = yOff;
        const carEpX = 0;
        const carEpY = Math.round(yBranch >= cPos.y ? ch / 2 : -ch / 2);

        const sep = fromCar ? `${carEpX}px ${carEpY}px` : `${othEpX}px ${othEpY}px`;
        const tep = fromCar ? `${othEpX}px ${othEpY}px` : `${carEpX}px ${carEpY}px`;

        const sPos = e.source().position(), tPos = e.target().position();
        const dx = tPos.x - sPos.x, dy = tPos.y - sPos.y;
        const len2 = dx * dx + dy * dy, len = Math.sqrt(len2);
        if (len < 1) return;

        // Single rounded 90° elbow at (railX, yBranch).
        const rx = railX - sPos.x, ry = yBranch - sPos.y;
        const sw = [(rx * dx + ry * dy) / len2];
        const sd = [(rx * -dy + ry * dx) / len];

        e.data({ sw, sd, sep, tep, lx: 0, ly: 0 });
        e.addClass("aux-bus");

        // Place each label centered on its own horizontal branch.
        const horizStart = oPos.x + othEpX;
        labelQueue.push({ e, center: { x: (horizStart + railX) / 2, y: yBranch } });
      });
    });
  });

  // 5. Place edge labels without overlaps. Runs outside the first cy.batch() so Cytoscape
  // has flushed the new node positions and geometry before edge midpoints are read.
  if (labelQueue.length > 0) {
    cy.batch(() => {
      for (const { e, center } of labelQueue) {
        const mid = e.midpoint();
        if (!mid || !Number.isFinite(mid.x) || !Number.isFinite(mid.y)) continue;
        const lx = Math.round(center.x - mid.x);
        const ly = Math.round(center.y - mid.y);
        if (Math.abs(lx) < 2000 && Math.abs(ly) < 2000) {
          e.data({ lx, ly });
        }
      }
    });
  } else if (d.kind === "zones") {
    // Slide each curved edge's label along its own bezier curve to avoid colliding with
    // neighboring labels, leaf boxes, or zone titles.
    type Rect = { x1: number; y1: number; x2: number; y2: number };
    const pad = 16;
    const placed: Rect[] = [];
    const boxes: Rect[] = [];
    cy.nodes().forEach((n: NodeSingular) => {
      const b = n.boundingBox({});
      if (n.isParent()) {
        // Reserve space around the centered top zone title pill.
        const tw = Math.min(200, Math.max(80, String(n.data("label") ?? "").length * 7.5 + 16));
        const cx = (b.x1 + b.x2) / 2;
        boxes.push({ x1: cx - tw / 2 - 8, y1: b.y1 - 26, x2: cx + tw / 2 + 8, y2: b.y1 + 8 });
        return;
      }
      boxes.push({ x1: b.x1 - 10, y1: b.y1 - 10, x2: b.x2 + 10, y2: b.y2 + 10 });
    });
    const overlapArea = (a: Rect, b: Rect) => {
      const ox = Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1);
      const oy = Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1);
      return ox > 0 && oy > 0 ? ox * oy : 0;
    };
    const candidates = [0.5, 0.34, 0.66, 0.24, 0.76, 0.42, 0.58, 0.17, 0.83];
    cy.batch(() => {
      cy.edges().forEach((e: EdgeSingular) => {
        const text = String(e.data("label") ?? "");
        if (!text) return;
        const mid = e.midpoint();
        const s = e.sourceEndpoint(), t = e.targetEndpoint();
        if (!mid || !s || !t || !Number.isFinite(mid.x)) return;
        const { width, height } = measureLabel(text, 120);
        // Quadratic Bezier point using Cytoscape's midpoint as the peak of the curve:
        // for B(0.5) = mid, the quadratic control point is Q = 2*mid - 0.5*(s + t).
        const qx = 2 * mid.x - 0.5 * (s.x + t.x);
        const qy = 2 * mid.y - 0.5 * (s.y + t.y);
        let best = { cx: mid.x, cy: mid.y, cost: Infinity };
        for (const u of candidates) {
          const inv = 1 - u;
          const cx = inv * inv * s.x + 2 * inv * u * qx + u * u * t.x;
          const cyPos = inv * inv * s.y + 2 * inv * u * qy + u * u * t.y;
          const r: Rect = { x1: cx - width / 2 - pad, y1: cyPos - height / 2 - pad, x2: cx + width / 2 + pad, y2: cyPos + height / 2 + pad };
          let cost = Math.abs(u - 0.5) * 40;
          for (const p of placed) cost += overlapArea(r, p) * 20;
          for (const b of boxes) cost += overlapArea(r, b) * 12;
          if (cost < best.cost) best = { cx, cy: cyPos, cost };
          if (cost === 0) break;
        }
        placed.push({ x1: best.cx - width / 2, y1: best.cy - height / 2, x2: best.cx + width / 2, y2: best.cy + height / 2 });
        e.data({ lx: Math.round(best.cx - mid.x), ly: Math.round(best.cy - mid.y) });
        e.addClass("placed-label");
      });
    });
  }
}

// Clear ELK orthogonal routing on a node's connected edges when the user drags or nudges it,
// so the arrows follow the box smoothly instead of keeping frozen bend points.
export function unrouteNodeEdges(n: NodeSingular) {
  n.connectedEdges(".routed, .routed-straight, .placed-label, .aux-bus").forEach((e: EdgeSingular) => {
    e.removeClass("routed routed-straight placed-label aux-bus");
    e.data({ lx: 0, ly: 0 });
  });
}
