<script lang="ts">
  // The chat's tabs, along the top, and the shown tab's panes, stacked top to bottom (one by default;
  // a pane's "split" adds one under it, in the same tab), each one conversation. The server
  // (src/chat.ts) keeps the tabs and panes; this follows its one event stream and hands each pane
  // what is meant for it. With several panes, the handle between two drags to resize them
  // (double-click: the same height again) and a pane's bar drags it up or down; both are kept (here,
  // in the page's storage). Ctrl+PageUp / Ctrl+PageDown: the tab before or after. In the desktop app, an agent that finishes or needs you while
  // you're in another window says so in a notification.
  import { onMount } from "svelte";
  import { api } from "../lib/code";
  import { chatFocus, S, setChatMid, store, ui } from "../lib/state.svelte";
  import { live } from "../lib/live";
  import type { ChatAgent, ChatSession, ChatTabs } from "../lib/types";
  import Chat from "./Chat.svelte";
  import IconButton from "./ui/IconButton.svelte";
  import Tab from "./ui/Tab.svelte";

  // `base`: the chat's API (the project's; in cockpit dev also the one on cockpit's checkout, SelfFix.svelte)
  let { hidden, onactivity, base = "api/chat/" }: { hidden: boolean; onactivity: (ask: boolean) => void; base?: string } = $props();

  type Ev = { type: string; pane?: number; [k: string]: any };
  let ids = $state<number[]>([]);
  let agents = $state<ChatAgent[]>([]), tabs = $state<ChatTabs>([]), on = $state(0);
  // Each pane's latest whole conversation, for a pane that mounts after it came; and its listener.
  const snaps = new Map<number, Ev>();
  const subs = new Map<number, (e: Ev) => void>();
  function listen(pane: number, f: (e: Ev) => void) {
    subs.set(pane, f);
    const s = snaps.get(pane);
    if (s) f(s);
    return () => { if (subs.get(pane) === f) subs.delete(pane); };
  }
  function setIds(next: number[]) {
    ids = next;
    if (base === "api/chat/" && !next.includes(chatFocus.pane)) chatFocus.pane = next[0] ?? 0; // the project's chat's panes only
  }

  // Order and sizes, by pane id. A pane the order doesn't know yet goes last.
  const load = <T,>(k: string, d: T): T => { try { return JSON.parse(store.get(k, "")) ?? d; } catch { return d; } };
  let order = $state<number[]>(load("cockpit-chat-order", []));
  let weights = $state<Record<number, number>>(load("cockpit-chat-weights", {}));
  const rank = (id: number) => { const i = order.indexOf(id); return i < 0 ? 1e6 + id : i; };
  const shown = $derived([...ids].sort((a, b) => rank(a) - rank(b)));
  // The shown panes' weights scaled to add up to their count: below 1 in total, CSS would leave the
  // rest of the panel empty (one pane left after closing the others, with its dragged-small weight).
  const grow = $derived.by(() => {
    const sum = shown.reduce((s, id) => s + (weights[id] ?? 1), 0) || 1;
    return Object.fromEntries(shown.map((id) => [id, ((weights[id] ?? 1) * shown.length) / sum]));
  });
  const MIN = 170, COMPACT = 280; // the least a pane can be; below COMPACT it saves room (Chat.svelte)
  let heights = $state<Record<number, number>>({});
  let box: HTMLElement;
  const paneEl = (id: number) => box.querySelector<HTMLElement>(`[data-cpane="${id}"]`)!;
  function follow(move: (e: PointerEvent) => void, done: (e: PointerEvent) => void) {
    const up = (e: PointerEvent) => { removeEventListener("pointermove", move); removeEventListener("pointerup", up); done(e); };
    addEventListener("pointermove", move); addEventListener("pointerup", up);
  }

  // The line between two panes: share their height between them.
  function resize(e: PointerEvent, i: number) {
    if (e.button !== 0) return;
    e.preventDefault();
    const a = shown[i - 1], b = shown[i], ha = paneEl(a).offsetHeight, hb = paneEl(b).offsetHeight, y0 = e.clientY;
    const w = (weights[a] ?? 1) + (weights[b] ?? 1);
    follow((ev) => {
      const h = Math.max(MIN, Math.min(ha + hb - MIN, ha + ev.clientY - y0));
      weights = { ...weights, [a]: (w * h) / (ha + hb), [b]: (w * (ha + hb - h)) / (ha + hb) };
    }, () => store.set("cockpit-chat-weights", JSON.stringify(weights)));
  }
  // Double-click on it: the two share their height equally.
  function even(i: number) {
    const a = shown[i - 1], b = shown[i], w = ((weights[a] ?? 1) + (weights[b] ?? 1)) / 2;
    weights = { ...weights, [a]: w, [b]: w };
    store.set("cockpit-chat-weights", JSON.stringify(weights));
  }
  // A pane's bar (not its buttons' clicks): past a few pixels it drags, and drops between the others.
  let drag = $state<{ id: number; at: number; y: number } | null>(null);
  function grab(e: PointerEvent, id: number) {
    const t = e.target as HTMLElement;
    if (shown.length < 2 || e.button !== 0 || !t.closest(".ctools") || t.closest(".ibtn, .seg")) return;
    const y0 = e.clientY;
    follow((ev) => {
      if (!drag && Math.abs(ev.clientY - y0) < 5) return;
      // where it would land: before the first pane whose middle is below the pointer
      const top = box.getBoundingClientRect().top;
      let at = shown.length, y = box.scrollHeight;
      for (let i = 0; i < shown.length; i++) {
        const r = paneEl(shown[i]).getBoundingClientRect();
        if (ev.clientY < r.top + r.height / 2) { at = i; y = r.top - top; break; }
      }
      drag = { id, at, y };
    }, () => {
      if (!drag) return;
      const rest = shown.filter((x) => x !== drag!.id), from = shown.indexOf(drag.id);
      rest.splice(drag.at > from ? drag.at - 1 : drag.at, 0, drag.id);
      order = rest;
      store.set("cockpit-chat-order", JSON.stringify(order));
      drag = null;
      // the press was a drag, not a click on the title
      const eat = (c: MouseEvent) => { c.stopPropagation(); c.preventDefault(); };
      addEventListener("click", eat, { capture: true, once: true });
      setTimeout(() => removeEventListener("click", eat, { capture: true }));
    });
  }

  // Agents that stopped working or started waiting, for the desktop's notifications (the window
  // shows none while it is the one you're in).
  function tell(was: ChatAgent[], now: ChatAgent[]) {
    for (const a of now) {
      const b = was.find((x) => x.key === a.key);
      if (a.asking && !b?.asking) window.cockpitDesktop?.notify?.("An agent needs you", about(a), true);
    }
    for (const b of was) {
      const a = now.find((x) => x.key === b.key); // gone: it finished with no tab
      if (b.busy && !a?.busy) window.cockpitDesktop?.notify?.("An agent finished", about(b), false);
    }
  }
  const about = (a: ChatAgent) => [S.project, a.preview.split("\n")[0].slice(0, 120)].filter(Boolean).join(": ");

  // The tabs: each named after its panes' conversations ("Chat 3", or its /rename title), with how
  // they are (one waiting for you, working, finished unseen). Names are asked again for one not
  // known yet (a new conversation is listed from its first reply).
  let names = $state<ChatSession[]>([]);
  const asked = new Set<string>();
  $effect(() => {
    const unknown = agents.flatMap((a) => (a.tab != null && a.session && !asked.has(a.session) ? [a.session] : []));
    if (!unknown.length) return;
    for (const s of unknown) asked.add(s);
    api.get<ChatSession[]>(base + "sessions").then((l) => { if (Array.isArray(l)) names = l; }).catch(() => {});
  });
  const agentOf = (key: number) => agents.find((a) => a.key === key);
  const others = $derived(agents.filter((a) => a.tab == null && (a.busy || a.asking)));
  const othersAsking = $derived(others.filter((a) => a.asking).length);
  let soloChat = $state<ReturnType<typeof Chat>>();
  let soloList = $state(false);
  const nameOf = (a: ChatAgent | undefined) => (a?.session && names.find((x) => x.id === a.session)?.title) || (a?.session ? "Chat" : "New chat");
  const tabAgents = (t: ChatTabs[number]) => t.panes.flatMap((p) => agentOf(p.key) ?? []);
  const pick = (id: number) => { if (id !== on) api.post(base + "tab", { tab: id }); };
  const closeTab = (id: number) => api.post(base + "tab/close", { tab: id });
  function tabKeys(e: KeyboardEvent) {
    if (!e.ctrlKey || e.altKey || e.metaKey || (e.key !== "PageUp" && e.key !== "PageDown") || tabs.length < 2) return;
    e.preventDefault(); e.stopPropagation();
    const i = tabs.findIndex((t) => t.id === on), n = tabs.length;
    pick(tabs[(i + (e.key === "PageDown" ? 1 : n - 1)) % n].id);
  }

  onMount(() => {
    return live(base + "events", (e: Ev) => {
      if (e.type === "init") {
        for (const p of e.panes) { const s = { ...p, type: "pane" }; snaps.set(p.pane, s); subs.get(p.pane)?.(s); }
        agents = e.agents; tabs = e.tabs; on = e.on;
        setIds(e.ids);
      } else if (e.type === "panes") setIds(e.ids);
      else if (e.type === "agents") {
        // a conversation no pane shows started waiting for an Allow/Deny
        const asked = e.agents.some((a: ChatAgent) => a.asking && a.pane == null && !agents.some((b) => b.session === a.session && b.asking));
        tell(agents, e.agents);
        agents = e.agents; tabs = e.tabs; on = e.on;
        if (asked) onactivity(true);
      } else if (e.pane != null) {
        if (e.type === "pane") snaps.set(e.pane, e);
        subs.get(e.pane)?.(e);
      }
    });
  });
</script>

<div class="chats" class:hide={hidden} class:many={shown.length > 1} class:dragging={!!drag} bind:this={box} onkeydown={tabKeys} role="presentation">
  <div class="cbar">
    <div class="segs" role="tablist" aria-label="Chat tabs">
      {#each tabs as t (t.id)}
        {@const as = tabAgents(t)}
        <Tab on={t.id === on} title={as.map((a) => a.preview || "A new conversation").join("\n\n")} onselect={() => pick(t.id)}
          onclose={tabs.length > 1 || as.some((a) => a.session) ? () => closeTab(t.id) : undefined}
          closeLabel="Close this tab (its conversations stay in the history, and keep working if they are)">
          {#if as.some((a) => a.asking)}<span class="cstate asking" title="Waiting for you">!</span>{:else if as.some((a) => a.busy)}<span class="spin"></span>{:else if as.some((a) => a.unread)}<span class="cunread" title="Finished"></span>{/if}<span class="ctname">{as.map(nameOf).join(" | ")}</span>
        </Tab>
      {/each}
    </div>
    <IconButton label="New tab: a new conversation" icon="plus" onclick={() => api.post(base + "new")} />
    {#if shown.length === 1 && base === "api/chat/"}
      <span class="grow"></span>
      <span class="chist">
        {#if others.length}<span class="cagents" class:asking={othersAsking > 0} title={othersAsking ? `${othersAsking} with no tab waiting for you` : `${others.length} more working, with no tab`}>{#if othersAsking}!{:else}<span class="spin"></span>{/if}{others.length}</span>{/if}
        <IconButton label="History: your conversations in this project" icon="history" on={soloList} onclick={() => soloChat?.toggleHistory()} />
      </span>
      <IconButton label="Split: another chat below, in this tab" icon="rows-2" onclick={() => api.post(base + "split", { pane: shown[0] })} />
    {/if}
    {#if base === "api/chat/"}
      {#if shown.length > 1}<span class="grow"></span>{/if}
      <IconButton label={ui.chatMid ? "Chat to the side: the code back in the middle" : "Chat to the middle: the code goes to the side"} icon={ui.chatMid ? "panel-right" : "columns-3"} onclick={() => setChatMid(!ui.chatMid)} />
    {/if}
  </div>
  {#each shown as id, i (id)}
    {#if i > 0}<div class="csplit" role="separator" aria-orientation="horizontal" title="Drag to resize · double-click for the same height" onpointerdown={(e) => resize(e, i)} ondblclick={() => even(i)}></div>{/if}
    <div class="cpane" class:lifted={drag?.id === id} data-cpane={id} style:flex-grow={grow[id]} bind:clientHeight={heights[id]} onpointerdown={(e) => grab(e, id)} role="presentation">
      {#if shown.length === 1}
        <Chat bind:this={soloChat} bind:listOpen={soloList} pane={id} {hidden} {onactivity} {agents} compact={false} {listen} closable={ids.length > 1 || tabs.length > 1} titled={false} {base} />
      {:else}
        <Chat pane={id} {hidden} {onactivity} {agents} compact={(heights[id] ?? 1e6) < COMPACT} {listen} closable={ids.length > 1 || tabs.length > 1} titled={true} {base} />
      {/if}
    </div>
  {/each}
  {#if drag}<div class="cdrop" style:top="{drag.y}px"></div>{/if}
</div>
