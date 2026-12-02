<script lang="ts" generics="T extends string">
  // A small menu: a quiet trigger showing the current choice, a popover of options. For settings
  // you rarely change, so they don't take a toolbar's room. Closes on a pick, a click outside, Escape.
  // From the keyboard: j / ↓ or Enter on the trigger opens it on the current choice, j k (or ↓ ↑),
  // Home End move, Enter picks, Escape or Tab closes (Escape back to the trigger).
  // `floating` draws the list over the page rather than in its place, for a trigger inside something
  // that clips (a panel with hidden overflow). `text`, `tip`, `note` (at its right end) and `dot` say how an option shows; the
  // trigger has a dot when another option than the current one does.
  import { tick } from "svelte";
  let { value, options, label, onpick, up = false, floating = false, text = (o) => o, tip, dot, note }: {
    value: T; options: readonly T[]; label: string; onpick: (v: T) => void; up?: boolean; floating?: boolean;
    text?: (o: T) => string; tip?: (o: T) => string; note?: (o: T) => string; dot?: (o: T) => boolean;
  } = $props();
  let at = $state("");
  let open = $state(false), root: HTMLElement, trig: HTMLButtonElement, list: HTMLElement | undefined = $state();
  const outside = (e: PointerEvent) => { if (open && !root?.contains(e.target as Node)) open = false; };
  const items = () => [...(list?.querySelectorAll<HTMLButtonElement>("[role=option]") ?? [])];
  async function show() {
    open = true;
    if (floating) {
      // under the trigger, or over it when there's more room there
      const r = trig.getBoundingClientRect(), below = innerHeight - r.bottom, over = below < 220 && r.top > below;
      at = `left:${Math.max(8, Math.min(r.left, innerWidth - 248))}px;` + (over ? `top:auto;bottom:${innerHeight - r.top + 4}px;max-height:${r.top - 16}px` : `top:${r.bottom + 4}px;max-height:${below - 16}px`);
    }
    await tick();
    (items().find((b) => b.classList.contains("on")) ?? items()[0])?.focus();
  }
  function close(back = true) { open = false; if (back) trig?.focus(); }
  function trigKeys(e: KeyboardEvent) {
    if (!open && (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "j" || e.key === "k")) { e.preventDefault(); show(); }
  }
  function listKeys(e: KeyboardEvent) {
    const all = items(), i = all.indexOf(document.activeElement as HTMLButtonElement);
    const down = e.key === "ArrowDown" || e.key === "j", up = e.key === "ArrowUp" || e.key === "k";
    const to = down ? (i + 1) % all.length : up ? (i - 1 + all.length) % all.length
      : e.key === "Home" ? 0 : e.key === "End" ? all.length - 1 : -1;
    if (to >= 0) { e.preventDefault(); all[to]?.focus(); }
    else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); }
    else if (e.key === "Tab") close(false);
  }
</script>

<svelte:window onpointerdown={outside} onkeydown={(e) => e.key === "Escape" && open && close()} />

<span class="menu" bind:this={root}>
  <button type="button" class="mtrig" class:on={open} bind:this={trig} title={label} aria-haspopup="listbox" aria-expanded={open}
    onclick={() => (open ? close(false) : show())} onkeydown={trigKeys}>
    <span class="mpick">{text(value)}</span><svg class="chev" viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><path d="M3 4.5l3 3 3-3" /></svg>{#if dot && options.some((o) => o !== value && dot(o))}<span class="mdot"></span>{/if}
  </button>
  {#if open}
    <div class="pop mlist" class:up class:floating style={at} bind:this={list} role="listbox" tabindex="-1" aria-label={label} onkeydown={listKeys}>
      {#each options as o}
        <button type="button" role="option" aria-selected={o === value} class:on={o === value} title={tip?.(o)} onclick={() => { close(); if (o !== value) onpick(o); }}>{text(o)}{#if note?.(o)}<span class="mnote">{note(o)}</span>{/if}{#if dot?.(o)}<span class="mdot"></span>{/if}</button>
      {/each}
    </div>
  {/if}
</span>
