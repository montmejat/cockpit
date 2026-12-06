// Keeping lines and text sharp on the owner's screen, at 1x and at 1.25x.
//
// Two scales are at work. WebKitGTK renders at a whole scale, devicePixelRatio (D): 1, or 2 on a
// screen at 1.25. GTK then shrinks that picture to the screen's own scale (S, 1.25), which the
// desktop app tells the page (screenScale). So:
//   - a layer WebKit draws apart (a scrolling box) is resampled, and its text blurs, unless it sits
//     on WebKit's grid: multiples of 1/D CSS px (px());
//   - a 1px line lands on a screen pixel only on both grids: every lineStep() CSS px (1 at 1x,
//     4 at 1.25x, 0.5 at 2x). Off it, it's drawn as two half-grey pixels.
// The fixed frame (header, bars) is laid out on that grid in app.css (heights that are multiples
// of 4, lines drawn outside the boxes); widths that come from the window or a drag go through
// onLine(). npm run audit measures all of it in WebKitGTK, scene by scene.

/** A length rounded to whole device pixels (WebKit's grid). */
export const px = (v: number) => Math.round(v * devicePixelRatio) / devicePixelRatio;

let screen = window.cockpitScreenScale ?? devicePixelRatio;

/** The screen's scale: the desktop app's (1.25 at 125%), else the browser's devicePixelRatio. */
export const screenScale = () => screen;

function setScreen(s: unknown) {
  if (typeof s !== "number" || !(s > 0) || Math.abs(s - screen) < 0.001) return;
  screen = s;
  dispatchEvent(new Event("cockpit-grid"));
}
addEventListener("cockpit-screen-scale", (e) => setScreen((e as CustomEvent).detail));
window.cockpitDesktop?.screenScale?.().then(setScreen, () => {});

/** The smallest CSS length on both grids: where a line starts on a whole screen pixel. */
export function lineStep() {
  const D = devicePixelRatio;
  for (let n = 1; n <= 32; n++) {
    const x = n / D;
    if (Math.abs(x * screen - Math.round(x * screen)) < 0.01) return x;
  }
  return 1;
}

/** `v` moved to the nearest place a line can start on a screen pixel. */
export const onLine = (v: number) => { const s = lineStep(); return Math.round(v / s) * s; };

/** Calls `f` when the grid changes: the screen's scale (another monitor) or the window's size. */
export function onGridChange(f: () => void) {
  addEventListener("cockpit-grid", f);
  addEventListener("resize", f);
  return () => { removeEventListener("cockpit-grid", f); removeEventListener("resize", f); };
}
