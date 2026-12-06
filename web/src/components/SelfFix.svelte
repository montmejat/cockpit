<script lang="ts" module>
  // Fix cockpit from cockpit (cockpit dev: src/selffix.ts). A panel floats over this window with the
  // chat of an agent working in cockpit's own checkout. The pen draws right on the app, any shape
  // around what's wrong; a line of words, Enter, and the agent gets the drawing (the window's
  // picture with the marks, from the desktop app), the words and what the page has under each mark.
  // Its answer comes in the panel; more drawing goes into the same conversation, until "new fix".
  import { store } from "../lib/state.svelte";
  const fx = $state({ open: store.get("cockpit-fix-open", "") === "1", pen: false });
  export function startFix() { fx.open = true; fx.pen = true; store.set("cockpit-fix-open", "1"); }
</script>

<script lang="ts">
  import { tick } from "svelte";
  import { api } from "../lib/code";
  import { screenScale } from "../lib/crisp";
  import { S, ui } from "../lib/state.svelte";
  import Chats from "./Chats.svelte";
  import Icon from "./ui/Icon.svelte";

  const BASE = "api/selffix/chat/";
  type Pt = { x: number; y: number };
  let strokes = $state<Pt[][]>([]);
  let note = $state(""), err = $state(""), sending = $state(false), small = $state(false);
  let canvas: HTMLCanvasElement | undefined = $state(), panel: HTMLElement | undefined = $state(), noteEl: HTMLInputElement | undefined = $state();
  let line: Pt[] | null = null;
  const LINE = 3; // the pen: the theme's red (--bad), 3 CSS px

  const close = () => { fx.open = false; fx.pen = false; store.set("cockpit-fix-open", ""); };
  const stopPen = () => { fx.pen = false; strokes = []; line = null; note = ""; err = ""; };
  $effect(() => { if (fx.pen) { small = false; tick().then(() => { size(); noteEl?.focus(); }); } });

  function size() {
    if (!canvas) return;
    canvas.width = Math.round(innerWidth * devicePixelRatio); canvas.height = Math.round(innerHeight * devicePixelRatio);
    redraw();
  }
  function redraw() {
    const g = canvas?.getContext("2d"); if (!g) return;
    const k = devicePixelRatio;
    g.clearRect(0, 0, canvas!.width, canvas!.height);
    g.strokeStyle = getComputedStyle(document.documentElement).getPropertyValue("--bad").trim();
    g.lineWidth = LINE * k; g.lineCap = g.lineJoin = "round";
    for (const s of line ? [...strokes, line] : strokes) { g.beginPath(); s.forEach((p, i) => (i ? g.lineTo(p.x * k, p.y * k) : g.moveTo(p.x * k, p.y * k))); g.stroke(); }
  }
  const at = (e: PointerEvent): Pt => ({ x: e.clientX, y: e.clientY });
  function down(e: PointerEvent) { if (e.button !== 0) return; line = [at(e)]; try { canvas!.setPointerCapture(e.pointerId); } catch {} }
  function move(e: PointerEvent) { if (line) { line.push(at(e)); redraw(); } }
  function up() { if (!line) return; if (line.length > 2) strokes = [...strokes, line]; line = null; redraw(); noteEl?.focus(); }
  const undo = () => { strokes = strokes.slice(0, -1); redraw(); };

  // What the page has under a mark: the element on top at points spread inside its shape, each
  // written as its path from a named ancestor (tag.classes#id) and its text.
  function inside(p: Pt, s: Pt[]) {
    let c = false;
    for (let i = 0, j = s.length - 1; i < s.length; j = i++)
      if ((s[i].y > p.y) !== (s[j].y > p.y) && p.x < ((s[j].x - s[i].x) * (p.y - s[i].y)) / (s[j].y - s[i].y) + s[i].x) c = !c;
    return c;
  }
  const label = (el: Element) => el.tagName.toLowerCase() + (el.id ? "#" + el.id : "") + [...el.classList].filter((c) => !c.startsWith("svelte-")).map((c) => "." + c).join("");
  function describe(el: Element) {
    const path: string[] = [];
    for (let e: Element | null = el; e && e !== document.body && path.length < 5; e = e.parentElement) { path.unshift(label(e)); if (e.id) break; }
    const text = (el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 60);
    return path.join(" > ") + (text ? ` "${text}"` : "");
  }
  function under(s: Pt[]) {
    const xs = s.map((p) => p.x), ys = s.map((p) => p.y);
    const box = { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
    const seen = new Set<Element>(), n = 7, loop = s.length > 8;
    for (let i = 0; i <= n; i++) for (let j = 0; j <= n; j++) {
      const p = { x: box.x + (box.w * i) / n, y: box.y + (box.h * j) / n };
      if (loop && !inside(p, s)) continue;
      const el = document.elementFromPoint(p.x, p.y);
      if (el && !panel?.contains(el)) seen.add(el);
    }
    // the innermost ones: an element whose child is listed too says nothing more
    const els = [...seen].filter((e) => ![...seen].some((o) => o !== e && e.contains(o)));
    return { box, elements: els.slice(0, 12).map(describe) };
  }

  // The window as the owner sees it, with the marks: the desktop app's own picture (WebKitGTK's
  // drawing), the panel out of the way. None in a browser tab or an app built before it.
  async function picture() {
    const d = window.cockpitDesktop;
    if (!d?.snapshot) return null;
    panel!.style.visibility = "hidden";
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    try {
      const r = await d.snapshot();
      if ("error" in r) return null;
      const img = new Image(); img.src = "data:image/png;base64," + r.data; await img.decode();
      const t = document.createElement("canvas"); t.width = 240; t.height = Math.round((240 * img.naturalHeight) / img.naturalWidth);
      t.getContext("2d")!.drawImage(img, 0, 0, t.width, t.height);
      return { media: "image/png" as const, data: r.data, thumb: t.toDataURL("image/jpeg", 0.8) };
    } finally { panel!.style.visibility = ""; }
  }

  async function send() {
    if (sending || (!strokes.length && !note.trim())) return;
    sending = true; err = "";
    try {
      canvas!.style.pointerEvents = "none"; // elementFromPoint sees the app, not the pen's layer
      const marks = strokes.map(under);
      canvas!.style.pointerEvents = "";
      const image = await picture();
      await api.post(BASE.replace("chat/", "send"), {
        note, image, marks,
        view: { project: S.workspace?.name ?? S.project, width: innerWidth, height: innerHeight, scale: screenScale(), agent: navigator.userAgent, tab: ui.side },
      });
      stopPen();
    } catch (e) {
      const m = (e as Error).message;
      err = /404|not found/i.test(m) ? "cockpit's server is older than this page: click \"restart cockpit\" in the top bar" : "couldn't send it: " + m;
    } finally { sending = false; if (canvas) canvas.style.pointerEvents = ""; }
  }
  const newFix = () => api.post("api/selffix/new").catch((e) => (err = String(e)));
  function keys(e: KeyboardEvent) {
    if (!fx.pen) return;
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); stopPen(); }
    else if (e.key === "z" && (e.ctrlKey || e.metaKey) && document.activeElement !== noteEl) { e.preventDefault(); undo(); }
  }
</script>

<svelte:window onkeydowncapture={keys} onresize={size} />

{#if fx.pen}<canvas id="fixpen" bind:this={canvas} onpointerdown={down} onpointermove={move} onpointerup={up} onpointercancel={up}></canvas>{/if}
{#if fx.open}
  <section id="fixpanel" class="raised" class:small bind:this={panel} aria-label="Fix cockpit">
    <header>
      <b>Fix cockpit</b>
      <span class="grow"></span>
      <button type="button" class="ibtn" class:on={fx.pen} title={fx.pen ? "Stop drawing (Esc)" : "Draw around what's wrong, right on the app"} aria-label="Draw" onclick={() => (fx.pen ? stopPen() : (fx.pen = true))}><Icon name="pen-line" /></button>
      <button type="button" class="ibtn" title="New fix: what you draw next starts a new conversation" aria-label="New fix" onclick={newFix}><Icon name="plus" /></button>
      <button type="button" class="ibtn" title={small ? "Show the conversation" : "Fold it down"} aria-label="Fold" onclick={() => (small = !small)}><Icon name={small ? "chevron-up" : "chevron-down"} /></button>
      <button type="button" class="ibtn" title="Close (the conversation stays: open it again from the top bar)" aria-label="Close" onclick={close}><Icon name="x" /></button>
    </header>
    {#if fx.pen}
      <form class="fixnote" onsubmit={(e) => { e.preventDefault(); send(); }}>
        <span class="fixhint">{strokes.length ? `${strokes.length} mark${strokes.length > 1 ? "s" : ""}` : "Draw around it"}</span>
        <input bind:this={noteEl} bind:value={note} placeholder="What's wrong? Enter sends" />
        <button type="button" onclick={undo} disabled={!strokes.length} title="Take back the last mark (Ctrl+Z)">Undo</button>
        <button type="submit" class="go" disabled={sending || (!strokes.length && !note.trim())}>{sending ? "…" : "Send"}</button>
      </form>
    {/if}
    {#if err}<p class="fixerr">{err}</p>{/if}
    <div class="fixchat" class:hide={small}><Chats base={BASE} hidden={small} onactivity={() => (small = false)} /></div>
  </section>
{/if}
