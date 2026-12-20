<script lang="ts" module>
  import { store } from "../lib/state.svelte";
  import { onGridChange, onLine } from "../lib/crisp";
  const clamp = (w: number, min: number) => Math.round(Math.max(min, Math.min(w, window.innerWidth * 0.6)));
  // A panel's width as you left it last time (Grip puts its edge on the grid once it's shown).
  export const savedWidth = (key: string, def: number, min = 200) => clamp(+store.get(key, String(def)) || def, min);
  // The width that puts the panel's edge line on a screen pixel (crisp.ts): a panel on the left
  // (its grip on its right edge) has its line at its width, one on the right at the window's width
  // minus its own.
  const fit = (w: number, edge: "left" | "right") => {
    if (edge === "right") return onLine(w);
    const all = document.documentElement.clientWidth;
    return all - onLine(all - w);
  };
</script>

<script lang="ts">
  import { untrack } from "svelte";
  // The resize handle on a panel's edge: drag it (the width is kept between visits), double-click
  // it for the default width. `edge` is the side of the panel it sits on.
  let { width = $bindable(), def, key, edge, min = 200 }: { width: number; def: number; key: string; edge: "left" | "right"; min?: number } = $props();
  let dragging = $state(false);
  $effect(() => {
    const snap = () => untrack(() => { width = fit(width, edge); });
    snap();
    return onGridChange(snap);
  });

  function drag(e: PointerEvent) {
    e.preventDefault();
    const grip = e.currentTarget as HTMLElement, x0 = e.clientX, w0 = width, sign = edge === "right" ? 1 : -1;
    grip.setPointerCapture(e.pointerId);
    dragging = true;
    const move = (m: PointerEvent) => (width = fit(clamp(w0 + sign * (m.clientX - x0), min), edge));
    const up = () => { dragging = false; store.set(key, String(width)); grip.removeEventListener("pointermove", move); grip.removeEventListener("pointerup", up); };
    grip.addEventListener("pointermove", move);
    grip.addEventListener("pointerup", up);
  }
  function reset() { width = fit(def, edge); store.set(key, String(width)); }
</script>

<div class="sgrip {edge}" class:dragging role="separator" aria-orientation="vertical" title="Drag to resize · double-click for the default width" onpointerdown={drag} ondblclick={reset}></div>
