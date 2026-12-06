// Run inside the page (audit.ts injects it in each scene): what will look broken on the owner's
// screen, measured where WebKitGTK laid things out. Plain JS, no imports: it's evaluated as a script.
//
// S is the screen's scale (1, 1.25, 2). devicePixelRatio (D) is WebKit's own: GTK gives it a whole
// scale, the next one up (2 at 1.25), and shrinks its picture to S. So:
//   - a layer (a scrolling box, a transformed one) is drawn without resampling when it sits on
//     WebKit's grid (multiples of 1/D CSS px);
//   - WebKit paints a border or a background snapped to its own pixels, which GTK then scales by
//     S/D: a line lands on a screen pixel only when its snapped place is on the screen's grid too
//     (every 4 CSS px at 1.25; always at 1x and 2x). Off it, a 1px line is spread over two pixels,
//     each half grey. Icons are snapped the same way.
// Returns {rule: {element: {n, detail}}}: how often each element breaks each rule, with one example.
function cockpitAudit(S) {
  const D = devicePixelRatio, EPS = 0.02;
  const whole = (v) => Math.abs(v - Math.round(v)) < EPS;
  const onDev = (x) => whole(x * D);
  // WebKit paints borders and backgrounds snapped to its own pixels; then GTK scales those by S/D.
  const onScreen = (x) => whole((Math.round(x * D) / D) * S);
  const at = (x) => `${+x.toFixed(2)}${S !== 1 ? ` (${+(x * S).toFixed(2)} on screen)` : ""}`;
  const out = {};
  let checked = 0;

  // A short, stable name for an element: tag.class up to three levels, without Svelte's hashes.
  const one = (el) => {
    if (el.id) return `#${el.id}`;
    const cls = [...el.classList].filter((c) => !c.startsWith("svelte-")).slice(0, 2);
    return el.tagName.toLowerCase() + cls.map((c) => "." + c).join("");
  };
  const label = (el) => {
    const parts = [];
    for (let e = el; e && e !== document.body && parts.length < 3; e = e.parentElement) {
      parts.unshift(one(e));
      if (e.id) break;
    }
    return parts.join(" > ");
  };
  const add = (rule, el, detail) => {
    const r = (out[rule] ??= {}), k = label(el);
    (r[k] ??= { n: 0, detail }).n++;
  };
  const clear = (c) => !c || c === "transparent" || /rgba?\([^)]*,\s*0\)$/.test(c) || /\/\s*0\)$/.test(c);
  const ownText = (el) => [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
  const scrolls = (el, s) => (el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1) && /auto|scroll/.test(s.overflowX + s.overflowY);

  for (const el of document.body.querySelectorAll("*")) {
    if (el.closest("svg") && el.tagName.toLowerCase() !== "svg") continue;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0 || r.bottom <= 0 || r.right <= 0 || r.top >= innerHeight || r.left >= innerWidth) continue;
    const s = getComputedStyle(el);
    if (s.visibility !== "visible") continue;
    checked++;

    // Lines: borders, 1px inset shadows used as borders, and thin boxes used as rules.
    for (const side of ["top", "right", "bottom", "left"]) {
      const w = parseFloat(s.getPropertyValue(`border-${side}-width`));
      if (!w || s.getPropertyValue(`border-${side}-style`) === "none" || clear(s.getPropertyValue(`border-${side}-color`))) continue;
      const start = side === "top" ? r.top : side === "left" ? r.left : side === "bottom" ? r.bottom - w : r.right - w;
      if (!onScreen(start)) add("line-off-grid", el, `border-${side} at ${at(start)}`);
      if (!whole(w)) add("line-width", el, `border-${side} ${w}px`);
    }
    for (const m of s.boxShadow.matchAll(/inset[^,]*?(-?[\d.]+)px\s+(-?[\d.]+)px\s+(-?[\d.]+)px\s+(-?[\d.]+)px|(-?[\d.]+)px\s+(-?[\d.]+)px\s+(-?[\d.]+)px\s+(-?[\d.]+)px[^,]*inset/g)) {
      const [x, y, blur, spread] = (m[1] !== undefined ? m.slice(1, 5) : m.slice(5, 9)).map(Number);
      if (blur || !(spread || x || y)) continue;
      if (!onScreen(r.top) || !onScreen(r.left)) add("line-off-grid", el, `inset shadow at ${at(r.left)}, ${at(r.top)}`);
      if (!whole(spread || Math.abs(x) || Math.abs(y))) add("line-width", el, `inset shadow ${spread || Math.abs(x) || Math.abs(y)}px`);
    }
    if ((r.height <= 2 || r.width <= 2) && !clear(s.backgroundColor) && !el.textContent.trim()) {
      const start = r.height <= 2 ? r.top : r.left;
      if (!onScreen(start)) add("line-off-grid", el, `${r.height <= 2 ? "rule" : "bar"} at ${at(start)}`);
    }

    // Layers WebKit draws apart and then places: off its grid they're resampled, and their text blurs.
    if (scrolls(el, s)) {
      for (const [k, v] of [["left", r.left], ["top", r.top], ["width", r.width], ["height", r.height]])
        if (!onDev(v)) { add("layer-off-grid", el, `scrolling box ${k} ${at(v)}`); break; }
      if (!onDev(el.scrollTop)) add("layer-off-grid", el, `scrolled by ${el.scrollTop}px`);
    }
    const t = s.transform;
    if (t && t !== "none" && el.textContent.trim()) {
      const m = t.match(/^matrix\(([^)]+)\)$/)?.[1].split(",").map(Number);
      if (m && m[0] === 1 && m[1] === 0 && m[2] === 0 && m[3] === 1) {
        if (!onDev(r.left) || !onDev(r.top)) add("layer-off-grid", el, `moved box at ${at(r.left)}, ${at(r.top)}`);
      } else add("text-in-scaled-layer", el, `transform: ${t}`);
    }
    if (el.textContent.trim() && ((s.filter && s.filter !== "none") || (s.webkitBackdropFilter && s.webkitBackdropFilter !== "none") || (s.backdropFilter && s.backdropFilter !== "none")))
      add("text-in-scaled-layer", el, `filter: ${s.filter !== "none" ? s.filter : s.backdropFilter || s.webkitBackdropFilter}`);

    // Icons at a whole size (WebKit snaps where they're drawn, not how big).
    if (el.tagName.toLowerCase() === "svg" && el.classList.contains("icon") && (!whole(r.width) || !whole(r.height)))
      add("icon-size", el, `${+r.width.toFixed(2)}×${+r.height.toFixed(2)}`);

    // Text: whole font sizes, and nothing cut off without an ellipsis.
    if (ownText(el)) {
      const fs = parseFloat(s.fontSize);
      if (!whole(fs)) add("font-size", el, `${fs}px`);
      if (/hidden|clip/.test(s.overflowX) && el.scrollWidth > el.clientWidth + 1 && s.textOverflow !== "ellipsis")
        add("text-clipped", el, `${el.scrollWidth}px of text in ${el.clientWidth}px`);
    }
  }
  return { scale: S, dpr: D, checked, rules: out };
}
