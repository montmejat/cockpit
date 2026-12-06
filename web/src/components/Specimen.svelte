<script lang="ts">
  // Every piece of the page's look in one place (?specimen): the tokens (type, colours, corners,
  // shadows, sizes, spacing), the icon set at each size, the shared pieces of components/ui in their
  // states, and every button style app.css defines, read from the stylesheet itself, so one-off
  // styles show up next to the shared ones. To judge the look as a whole, and checked like the rest
  // (.cockpit/checks/scenes.mjs, "specimen"). A new piece in components/ui goes here too
  // (.cockpit/checks/pieces.mjs).
  import { ICONS, type IconName } from "../lib/icons";
  import { confirmLoss } from "../lib/confirm.svelte";
  import { projects } from "../lib/projects.svelte";
  import { screenScale } from "../lib/crisp";
  import Icon from "./ui/Icon.svelte";
  import IconButton from "./ui/IconButton.svelte";
  import Tab from "./ui/Tab.svelte";
  import Menu from "./ui/Menu.svelte";
  import ProjectPick from "./ui/ProjectPick.svelte";

  const FONT = ["2xs", "xs", "s", "m", "l", "xl", "code"];
  const COLOURS = ["fg", "muted", "icon", "line", "bg", "card", "side", "head", "well", "btn", "btn-hover", "accent", "sel", "ok", "warn", "bad", "hot", "add", "del", "add-bg", "del-bg", "rev", "edge"];
  const RADII = ["xs", "s", "m", "l", "pill"];
  const SHADOWS = ["raise", "pop", "modal"];
  const CONTROLS = ["ctl", "ctl-s", "ctl-xs", "bar-h"];
  const SPACING = [2, 4, 6, 8, 12, 16, 24, 32];
  const ICON_SIZES = [10, 12, 14, 16];
  const names = Object.keys(ICONS) as IconName[];

  let theme = $state(document.documentElement.dataset.theme ?? "");
  $effect(() => { if (theme) document.documentElement.dataset.theme = theme; else delete document.documentElement.dataset.theme; });

  let tab = $state("one");
  let size = $state("Medium");
  let answer = $state("");
  const pick = $state({ name: projects[0]?.name ?? "" });

  // Every `button.<class>` app.css styles on its own: the shared look and the one-offs, side by side.
  const buttonStyles = (() => {
    const found = new Set<string>();
    for (const sheet of document.styleSheets) {
      let rules: CSSRuleList;
      try { rules = sheet.cssRules; } catch { continue; }
      for (const r of rules) {
        if (!(r instanceof CSSStyleRule)) continue;
        for (const sel of r.selectorText.split(",")) {
          const m = sel.trim().match(/^button\.([a-z][\w-]*)$/);
          if (m) found.add(m[1]);
        }
      }
    }
    return [...found].sort();
  })();
</script>

<div id="specimen">
  <header class="sphead">
    <h1>Specimen</h1>
    <span class="spnote">screen scale {screenScale()} · WebKit draws at {devicePixelRatio}x</span>
    <span class="spgrow"></span>
    <div class="segs">
      <Tab on={theme === ""} onselect={() => (theme = "")}>System</Tab>
      <Tab on={theme === "light"} onselect={() => (theme = "light")}>Light</Tab>
      <Tab on={theme === "dark"} onselect={() => (theme = "dark")}>Dark</Tab>
    </div>
  </header>

  <section>
    <h2>Type</h2>
    {#each FONT as f (f)}
      <div class="sprow">
        <code class="splabel">--fs-{f}</code>
        <span style:font-size="var(--fs-{f})" class:mono={f === "code"}>The quick brown fox jumps over the lazy dog 0123456789</span>
        <span style:font-size="var(--fs-{f})" class="spbold" class:mono={f === "code"}>Semibold 600</span>
      </div>
    {/each}
  </section>

  <section>
    <h2>Colours</h2>
    <div class="spgrid">
      {#each COLOURS as c (c)}
        <div class="spswatch"><span class="spchip" style:background="var(--{c})"></span><code>--{c}</code></div>
      {/each}
    </div>
  </section>

  <section>
    <h2>Corners, shadows, control sizes, spacing</h2>
    <div class="spline">
      {#each RADII as r (r)}<div class="spbox" style:border-radius="var(--r-{r})"><code>--r-{r}</code></div>{/each}
    </div>
    <div class="spline">
      {#each SHADOWS as s (s)}<div class="spbox spcard" style:box-shadow="var(--shadow-{s})"><code>--shadow-{s}</code></div>{/each}
    </div>
    <div class="spline spbottom">
      {#each CONTROLS as c (c)}<div class="spctl" style:height="var(--{c})" style:width="var(--{c})"></div><code>--{c}</code>{/each}
    </div>
    <div class="spline spbottom">
      {#each SPACING as s (s)}<div class="spspace" style:width="{s}px"></div><code>{s}</code>{/each}
    </div>
  </section>

  <section>
    <h2>Icons</h2>
    {#each ICON_SIZES as s (s)}
      <div class="sprow">
        <code class="splabel">{s}px</code>
        <div class="spicons">{#each names as n (n)}<span title={n}><Icon name={n} size={s} /></span>{/each}</div>
      </div>
    {/each}
  </section>

  <section>
    <h2>Shared pieces (components/ui)</h2>
    <div class="sprow">
      <code class="splabel">IconButton</code>
      <IconButton label="New" icon="plus" onclick={() => {}} />
      <IconButton label="On" icon="rows-2" on onclick={() => {}} />
      <IconButton label="History" icon="history" onclick={() => {}} />
      <button class="ibtn" disabled title="Disabled"><Icon name="trash-2" /></button>
    </div>
    <div class="sprow">
      <code class="splabel">Tab in .segs</code>
      <div class="segs">
        <Tab on={tab === "one"} onselect={() => (tab = "one")}>One</Tab>
        <Tab on={tab === "two"} onselect={() => (tab = "two")} onclose={() => {}}>With close</Tab>
        <Tab on={tab === "three"} onselect={() => (tab = "three")}><Icon name="file" size={14} />With icon</Tab>
      </div>
    </div>
    <div class="sprow">
      <code class="splabel">Tab fill</code>
      <div class="segs spfill">
        <Tab fill on={tab === "one"} onselect={() => (tab = "one")}>One</Tab>
        <Tab fill on={tab === "two"} onselect={() => (tab = "two")}>Two</Tab>
        <Tab fill on={tab === "three"} onselect={() => (tab = "three")}>Three</Tab>
      </div>
    </div>
    <div class="sprow">
      <code class="splabel">Menu</code>
      <Menu label="Size" value={size} options={["Small", "Medium", "Large"]} onpick={(v) => (size = v)} />
    </div>
    {#if projects.length}
      <div class="sprow">
        <code class="splabel">ProjectPick</code>
        <ProjectPick value={projects.find((p) => p.name === pick.name) ?? projects[0]} onpick={(n) => (pick.name = n)} />
      </div>
    {/if}
    <div class="sprow">
      <code class="splabel">Confirm</code>
      <button class="chip" onclick={async () => (answer = (await confirmLoss("Discard the changes to this file?", "Discard")) ? "discarded" : "kept")}>Ask</button>
      <span class="spnote">{answer}</span>
    </div>
    <div class="sprow">
      <code class="splabel">Tooltip</code>
      <button class="chip" title="A tooltip  (Ctrl+T)">Hover me</button>
    </div>
  </section>

  <section>
    <h2>Marks</h2>
    <div class="sprow">
      <code class="splabel">status</code>
      <span class="dot st-working"></span>working <span class="dot st-partial"></span>partial <span class="dot st-broken"></span>broken <span class="dot st-planned"></span>planned
    </div>
    <div class="sprow">
      <code class="splabel">git</code>
      <span class="mark M">M</span><span class="mark A">A</span><span class="mark D">D</span>
      <span class="ref head">main</span><span class="ref more">+2</span><span class="ref tag"><Icon name="git-branch" size={12} />v1.0</span>
    </div>
    <div class="sprow">
      <code class="splabel">badges</code>
      <span class="sbadge">3</span><span class="sbadge">12</span>
      <span class="chip">chip</span><span class="chip on">chip on</span>
      <span class="spin"></span>
      <kbd>Ctrl+K</kbd>
    </div>
    <div class="sprow">
      <code class="splabel">inputs</code>
      <input placeholder="Type here" />
      <textarea rows="2" placeholder="A message"></textarea>
      <button class="csend" title="Send"><Icon name="arrow-up" /></button>
      <button class="csend" disabled title="Send"><Icon name="arrow-up" /></button>
    </div>
  </section>

  <section>
    <h2>Every button style in app.css ({buttonStyles.length})</h2>
    <p class="spnote">Each <code>button.&lt;class&gt;</code> the stylesheet styles, shown alone. More than a few kinds is the drift to fold into the shared pieces.</p>
    <div class="spgrid spbuttons">
      {#each buttonStyles as c (c)}
        <div class="spbtn"><button class={c}><Icon name="plus" size={12} />Label</button><code>{c}</code></div>
      {/each}
    </div>
  </section>
</div>

<style>
  #specimen{flex:1;min-height:0;overflow:auto;background:var(--bg);color:var(--fg)}
  .sphead{position:sticky;top:0;z-index:4;display:flex;align-items:center;gap:12px;height:40px;padding:0 16px;background:var(--head)}
  .sphead h1{margin:0;font-size:var(--fs-l);font-weight:600}
  .spgrow{flex:1}
  section{padding:16px 24px 24px;max-width:1200px}
  h2{margin:0 0 12px;font-size:var(--fs-m);font-weight:600;color:var(--muted)}
  .sprow{display:flex;align-items:center;flex-wrap:wrap;gap:8px;min-height:var(--ctl);margin-bottom:8px}
  .splabel{width:120px;flex:none;color:var(--muted);font-size:var(--fs-s)}
  .spbold{font-weight:600;color:var(--muted)}
  .spnote{color:var(--muted);font-size:var(--fs-s)}
  .spgrid{display:grid;grid-template-columns:repeat(auto-fill,minmax(160px,1fr));gap:8px}
  .spswatch{display:flex;align-items:center;gap:8px;font-size:var(--fs-s)}
  .spchip{width:24px;height:24px;border-radius:var(--r-s);box-shadow:inset 0 0 0 1px var(--line)}
  .spline{display:flex;align-items:center;flex-wrap:wrap;gap:16px;margin-bottom:16px}
  .spbottom{align-items:flex-end;gap:8px}
  .spbox{display:grid;place-items:center;width:120px;height:56px;background:var(--card);box-shadow:inset 0 0 0 1px var(--line);font-size:var(--fs-s)}
  .spcard{border-radius:var(--r-l)}
  .spctl{background:var(--btn);border-radius:var(--r-s)}
  .spspace{height:16px;background:var(--accent)}
  .spicons{display:flex;flex-wrap:wrap;gap:8px;color:var(--icon)}
  .spicons span{display:grid;place-items:center;width:24px;height:24px}
  .spfill{width:320px}
  .dot{display:inline-block;width:8px;height:8px;border-radius:50%}
  .sprow :global(.mark){margin-left:0}
  .spbuttons{grid-template-columns:repeat(auto-fill,minmax(200px,1fr))}
  /* a style made for one place (positioned, sized by its parent) stays in its cell */
  .spbtn{position:relative;contain:paint;display:flex;align-items:center;gap:8px;min-height:var(--ctl)}
  .spbtn code{color:var(--muted);font-size:var(--fs-xs)}
</style>
