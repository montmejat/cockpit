// Keeping text sharp. WebKitGTK draws a scrolling box (overflow:auto/scroll) into its own layer;
// when that box starts between two device pixels, is a fractional number of them wide or tall, or
// is scrolled by a fraction of one (every odd CSS pixel at 1.25x), the layer is resampled and every
// line of text in it comes out blurry. Pane splits (flex weights), dragged widths and percent
// sizes all leave such fractions, so two guards:
//   - `use:crisp` on a box that scrolls and floats (popovers, lists): it puts the box's corner, size
//     and scroll offset on the device-pixel grid whenever it, its content or what it sits in changes.
//   - `auditCrisp()` (dev builds, see main.ts): warns once per element about any scrolling box
//     that starts off the grid, so a new one gets caught while it's being made.
// Sizes set from pointer drags should go through `px()`.

/** A length rounded to whole device pixels. */
export const px = (v: number) => Math.round(v * devicePixelRatio) / devicePixelRatio;

const off = (v: number) => Math.abs(px(v) - v) > 0.01;

/** The smallest scroll step (CSS px) that moves by whole device pixels: 1 at 1x and 2x, 4 at 1.25x, 2 at 1.5x. */
const scrollStep = () => {
  for (let n = 1; n <= 8; n++) if (Math.abs(n * devicePixelRatio - Math.round(n * devicePixelRatio)) < 0.01) return n;
  return 1;
};

/** Svelte action: keep this element's whole box on device pixels: its top-left corner, its width
 *  and height (the layer is resampled when its size is fractional too), and, once a scroll stops,
 *  how far it is scrolled (WebKit scrolls in CSS pixels, which at a fractional scale such as 1.25x
 *  land between device pixels). */
export function crisp(el: HTMLElement) {
  let raf = 0, idle = 0;
  const snap = () => {
    raf = 0;
    el.style.translate = el.style.width = el.style.height = "";
    const r = el.getBoundingClientRect();
    const dx = px(r.left) - r.left, dy = px(r.top) - r.top;
    if (Math.abs(dx) > 0.01 || Math.abs(dy) > 0.01) el.style.translate = `${dx}px ${dy}px`;
    // border-box sizes, so the box keeps its content; content changes re-run this (below)
    if (off(r.width)) el.style.width = `${px(r.width)}px`;
    if (off(r.height)) el.style.height = `${px(r.height)}px`;
  };
  const later = () => { if (!raf) raf = requestAnimationFrame(snap); };
  const settle = () => {
    clearTimeout(idle);
    idle = window.setTimeout(() => {
      const n = scrollStep(), y = Math.round(el.scrollTop / n) * n, x = Math.round(el.scrollLeft / n) * n;
      if (y !== el.scrollTop || x !== el.scrollLeft) el.scrollTo({ top: y, left: x, behavior: "instant" });
    }, 120);
  };
  const ro = new ResizeObserver(later);
  ro.observe(el);
  if (el.offsetParent) ro.observe(el.offsetParent);
  // a fixed width/height no longer follows the content: what's in it changing re-measures it
  const mo = new MutationObserver(later);
  mo.observe(el, { subtree: true, childList: true, characterData: true });
  el.addEventListener("scroll", settle, { passive: true });
  addEventListener("resize", later);
  snap();
  return {
    destroy() {
      ro.disconnect(); mo.disconnect(); el.removeEventListener("scroll", settle);
      removeEventListener("resize", later); cancelAnimationFrame(raf); clearTimeout(idle);
    },
  };
}

/** Dev check: warn about scrolling boxes that start between device pixels. */
export function auditCrisp() {
  const seen = new WeakSet<Element>();
  let t = 0;
  const run = () => {
    t = 0;
    for (const el of document.querySelectorAll<HTMLElement>("body *")) {
      if (seen.has(el) || el.scrollHeight <= el.clientHeight && el.scrollWidth <= el.clientWidth) continue;
      const s = getComputedStyle(el);
      if (!/auto|scroll/.test(s.overflow + s.overflowX + s.overflowY)) continue;
      const r = el.getBoundingClientRect();
      if (!r.width || !(off(r.left) || off(r.top))) continue;
      seen.add(el);
      console.warn(`[crisp] scrolling box off the pixel grid (${r.left.toFixed(2)}, ${r.top.toFixed(2)}): its text will be blurry. Add use:crisp or round what sizes it.`, el);
    }
  };
  const later = () => { clearTimeout(t); t = window.setTimeout(run, 500); };
  new MutationObserver(later).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["style", "class"] });
  addEventListener("resize", later);
  later();
}
