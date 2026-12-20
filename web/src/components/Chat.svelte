<script lang="ts">
  // One chat pane: one conversation (Chats.svelte has the tabs, and stacks a tab's panes). Cockpit
  // runs the agent itself (src/chat.ts); the pane follows it live: replies stream in, tool calls show
  // as one line each (click for more), auto mode's questions as Allow/Deny cards. The bar names the
  // conversation; the clock opens the history: every past conversation, to search and reopen, and
  // how many agents work with no tab. An agent with
  // its own copy of the project (src/copies.ts) has its changes over the message box, to bring in. The ring by "send" shows how full this conversation is, and
  // hovering it, how much of your plan's limits you've used.
  import { onMount, tick, untrack } from "svelte";
  import { api, codeRefs, copyTargetAt, fileRefAt, mdGrowing } from "../lib/code";
  import { projects } from "../lib/projects.svelte";
  import { viewing } from "../lib/viewing";
  import { chatAttach, chatDraft, chatFocus, copyRev, openCopyDiff, openFile, S, store, type ChatAttached } from "../lib/state.svelte";
  import type { ChatAgent, ChatCopy, ChatItem, ChatSession, Usage } from "../lib/types";
  import Icon from "./ui/Icon.svelte";
  import IconButton from "./ui/IconButton.svelte";
  import Tab from "./ui/Tab.svelte";
  import Menu from "./ui/Menu.svelte";

  // `base`: the chat's API (the project's; in cockpit dev also the one on cockpit's checkout, SelfFix.svelte)
  let { pane, hidden, onactivity, agents, compact, listen, closable, titled = true, listOpen = $bindable(false), base = "api/chat/" }: {
    pane: number; hidden: boolean; onactivity: (ask: boolean) => void; agents: ChatAgent[]; base?: string;
    compact: boolean; titled?: boolean; listOpen?: boolean;
    listen: (pane: number, f: (e: any) => void) => () => void; closable: boolean;
  } = $props();

  let items: ChatItem[] = $state([]);
  let busy = $state(false), model = $state("opus"), models: string[] = $state([]);
  let context = $state<{ used: number; max: number } | null>(null);
  let session: string | null = $state(null);
  let own = $state<ChatCopy>(null), copyOpen = $state(false);
  let copyErr = $state("");
  const added = $derived((own?.files ?? []).reduce((n, f) => n + f.added, 0)), removed = $derived((own?.files ?? []).reduce((n, f) => n + f.removed, 0));
  async function onCopy(what: "bring" | "discard" | "undo" | "fix") {
    copyErr = "";
    const r = await post("copy", { what }).catch((e) => ({ error: String(e) })) as { error?: string } | undefined;
    copyErr = r?.error ?? "";
  }
  // Jobs the agent left running in the background (shell commands, subagents), and since when.
  let background: { id: string; description: string; type: string; since: string }[] = $state([]);
  // A clock for "running for…", ticking only while something runs.
  let clock = $state(Date.now());
  $effect(() => {
    if (!busy && !background.length) return;
    const t = setInterval(() => (clock = Date.now()), 1000);
    return () => clearInterval(t);
  });
  // "45 s", "2 min 10 s", "1 h 05 min".
  const dur = (ms: number) => {
    const s = Math.max(0, Math.round(ms / 1000));
    return s < 60 ? s + " s" : s < 3600 ? Math.floor(s / 60) + " min " + String(s % 60).padStart(2, "0") + " s" : Math.floor(s / 3600) + " h " + String(Math.floor((s % 3600) / 60)).padStart(2, "0") + " min";
  };
  // The agents working on conversations with no tab, and those of them waiting for an Allow/Deny.
  const others = $derived(agents.filter((a) => a.tab == null && (a.busy || a.asking)));
  let key = $state(0); // the conversation shown
  const mine = $derived(agents.filter((a) => a.key === key));
  const me = $derived(mine[0]);
  // What each conversation shown here had in the message box.
  const drafts = new Map<number, { text: string; images: Pasted[]; attached: ChatAttached[] }>();
  const othersAsking = $derived(others.filter((a) => a.asking).length);
  let text = $state("");
  // Text handed over from elsewhere (a review discussion's "ask"): put in front of what's typed,
  // in the pane last used.
  let draftSeen = chatDraft.n;
  $effect(() => {
    const n = chatDraft.n;
    if (n === draftSeen) return;
    draftSeen = n;
    if (untrack(() => chatFocus.pane) === pane) text = untrack(() => chatDraft.text + text);
  });
  // Context attached from elsewhere (the terminal's Ctrl+L): chips over the message box, sent with it.
  let attached: ChatAttached[] = $state([]);
  let attachSeen = chatAttach.n;
  $effect(() => {
    const n = chatAttach.n;
    if (n === attachSeen) return;
    attachSeen = n;
    const a = untrack(() => chatAttach.item);
    if (a && untrack(() => chatFocus.pane) === pane) attached = [...untrack(() => attached).filter((x) => x.label !== a.label), a];
  });
  let msgs: HTMLElement;
  // The composer grows with what's typed (whole pixels, up to its max-height) instead of scrolling:
  // a scrolled textarea re-renders its text at fractional offsets in WebKitGTK and looks blurry.
  let ta: HTMLTextAreaElement;
  $effect(() => {
    text; compact;
    if (!ta) return;
    ta.style.height = "auto";
    ta.style.height = Math.ceil(ta.scrollHeight + ta.offsetHeight - ta.clientHeight) + "px";
  });
  let near = true;
  let list = $state<ChatSession[] | null>(null); // the conversations list, when open
  let usage: Usage | null = $state(null);
  let hover = $state(false), pinned = $state(false), ctxEl = $state<HTMLElement>();
  const ctxPct = $derived(context ? Math.min(100, (100 * context.used) / context.max) : null);
  let listEl = $state<HTMLElement>(), titleEl = $state<HTMLElement>();
  const unpin = (e: PointerEvent) => {
    if (pinned && !ctxEl?.contains(e.target as Node)) pinned = false;
    if (list && !listEl?.contains(e.target as Node) && !titleEl?.contains(e.target as Node) && !(e.target as HTMLElement)?.closest?.(".chist")) list = null;
  };
  // The history closed: the messages are back, at their end (hidden, they lost their scroll).
  $effect(() => { if (!list) untrack(() => stick(true)); });
  // File and code-name links in replies: every project of the window, this one first.
  const resolve = $derived(codeRefs([...projects].sort((a, b) => +b.here - +a.here).map((p) => ({ name: p.name, prefix: p.prefix, files: p.L.files ?? [], modules: p.L.modules ?? [] }))));
  // Copy a code block; the button shows a tick for a moment.
  async function copy(button: HTMLElement, text: string) {
    try { await navigator.clipboard.writeText(text); }
    catch { // no clipboard API (not a secure context): the old way
      const t = document.createElement("textarea");
      t.value = text; document.body.append(t); t.select(); document.execCommand("copy"); t.remove();
    }
    button.classList.add("done");
    setTimeout(() => button.classList.remove("done"), 1200);
  }
  // A click on a file reference or a code name in a reply opens that file at that line.
  function clickRef(e: MouseEvent) {
    const c = copyTargetAt(e.target);
    if (c) return copy(c.button, c.text);
    const r = fileRefAt(e.target);
    if (!r) return;
    e.preventDefault();
    openFile(r.path, r.line, r.end);
  }

  const pending = new Map<string, string>();
  let flushing = false;
  function flushDeltas() {
    flushing = false;
    for (const [id, add] of pending) { const it = items.find((x) => x.id === id); if (it) it.text = String(it.text ?? "") + add; }
    if (pending.size) { pending.clear(); stick(); onactivity(false); }
  }

  const stick = async (force = false) => { await tick(); if (msgs && (force || near)) msgs.scrollTop = msgs.scrollHeight; };

  // The other agents changed (one started, finished, asks): the open list follows.
  $effect(() => { agents; if (untrack(() => list)) refreshList(); });
  onMount(() => {
    const off = listen(pane, (e) => {
      if (e.type === "pane") {
        if (key && e.key !== key) {
          drafts.set(key, { text, images, attached });
          const d = drafts.get(e.key);
          if (d) ({ text, images, attached } = d);
          // a new conversation left empty, replaced by the one opened: what's typed comes along
          else if (agents.some((a) => a.key === key && !a.session && !a.busy) && e.session) {}
          else { text = ""; images = []; attached = []; }
        }
        key = e.key;
        sentView = ""; // another conversation, or this one again: it hears what's open anew
        items = e.items; busy = e.busy; background = e.background ?? []; model = e.model; models = e.models; context = e.context; session = e.session; own = e.copy; copyErr = "";
        stick(true);
      } else if (e.type === "state") { busy = e.busy; background = e.background ?? []; model = e.model; context = e.context; session = e.session; if (JSON.stringify(own) !== JSON.stringify(e.copy)) { own = e.copy; copyRev.n++; } }
      else if (e.type === "delta") {
        // A streamed reply's new text: gathered, and shown once per frame.
        pending.set(e.id, (pending.get(e.id) ?? "") + e.text);
        if (!flushing) { flushing = true; requestAnimationFrame(flushDeltas); }
      }
      else if (e.type === "item") {
        if (pending.has(e.item.id)) pending.delete(e.item.id); // the whole item supersedes them
        const i = items.findIndex((x) => x.id === e.item.id);
        if (i >= 0) items[i] = e.item; else items.push(e.item);
        stick();
        if (e.item.kind !== "user") onactivity(e.item.kind === "ask" && e.item.status === "waiting");
        if (e.item.kind === "done") { loadUsage(); if (session && !names.some((x) => x.id === session)) refreshList(); }
      }
    });
    loadUsage();
    const t = setInterval(loadUsage, 5 * 60_000);
    return () => { off(); clearInterval(t); };
  });
  $effect(() => { if (!hidden) stick(true); });

  // What you have open (lib/viewing.ts) goes with your message when it changed since the last one
  // in this conversation; its chip over the message box shows it, and its × leaves it out.
  // The fix panel's chat (SelfFix.svelte) is bare: the conversation and the message box, nothing
  // about the project (no history, split, model, context, "describe", nor what's open sent along).
  const bare = $derived(base !== "api/chat/");
  const view = $derived(bare ? null : viewing());
  let sentView = $state(""), skipView = $state("");
  const shownView = $derived(view && view.key !== sentView && view.key !== skipView ? view : null);
  // What's open, removed or already sent: offered again, faintly, for one click to add it back.
  const offeredView = $derived(view && !shownView ? view : null);
  const post = (what: string, body: object = {}) => api.post(base + what, { pane, ...body });
  function send() {
    const t = text.trim();
    if (!t && !images.length && !attached.length) return;
    const imgs = images.map(({ media, data, thumb }) => ({ media, data, thumb }));
    const att = attached.map(({ label, text }) => ({ label, text }));
    if (shownView) { att.unshift({ label: shownView.label, text: shownView.text }); sentView = shownView.key; }
    text = ""; images = []; attached = []; pasteErr = ""; near = true;
    post("send", { text: t, images: imgs, attached: att });
  }
  // Images pasted (Ctrl+V) or dropped into the message box go along with the message. Claude takes
  // png, jpeg, gif and webp up to 5 MB; big ones are scaled down to 1568 px, the most it looks at.
  type Pasted = { media: string; data: string; thumb: string };
  let images = $state<Pasted[]>([]), pasteErr = $state("");
  const TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];
  const asUrl = (f: Blob) => new Promise<string>((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.onerror = () => no(r.error); r.readAsDataURL(f); });
  async function scaled(f: Blob, max: number, type: string, quality?: number) {
    const bmp = await createImageBitmap(f), k = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const c = document.createElement("canvas");
    c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    c.getContext("2d")!.drawImage(bmp, 0, 0, c.width, c.height);
    bmp.close();
    return { url: c.toDataURL(type, quality), big: k < 1 };
  }
  async function addImages(files: File[]) {
    pasteErr = "";
    for (const f of files) {
      if (!TYPES.includes(f.type)) { pasteErr = `${f.type || "that file"}: only png, jpeg, gif or webp`; continue; }
      try {
        const full = await scaled(f, 1568, f.type === "image/jpeg" ? "image/jpeg" : "image/png", 0.9);
        const url = full.big || f.type === "image/png" || f.type === "image/jpeg" ? full.url : await asUrl(f);
        const [head, data] = url.split(",");
        const media = head.slice(5, head.indexOf(";"));
        if (data.length * 0.75 > 5e6) { pasteErr = "image too large (over 5 MB)"; continue; }
        images = [...images, { media, data, thumb: (await scaled(f, 240, "image/jpeg", 0.8)).url }];
      } catch (e) { pasteErr = "couldn't read the image: " + e; }
    }
  }
  function onPaste(e: ClipboardEvent) {
    const files = [...(e.clipboardData?.items ?? [])].filter((i) => i.kind === "file" && i.type.startsWith("image/")).map((i) => i.getAsFile()).filter((f): f is File => !!f);
    if (files.length) { e.preventDefault(); addImages(files); return; }
    // The desktop app (WebKitGTK 6) hands the page no image: a screenshot pastes nothing, an image
    // file copied pastes its path. The app reads the clipboard's image itself; no image, the text goes in.
    const txt = e.clipboardData?.getData("text/plain") ?? "", t = txt.trim();
    const imgPath = !t.includes("\n") && /^(file:\/\/)?\/.*\.(png|jpe?g|gif|webp|bmp|tiff?|avif|heic)$/i.test(t);
    const desk = window.cockpitDesktop;
    if (!desk?.clipboardImage || (txt && !imgPath)) return;
    e.preventDefault();
    const el = e.currentTarget as HTMLTextAreaElement, from = el.selectionStart, to = el.selectionEnd;
    desk.clipboardImage().then(async (img) => {
      if (img?.data) addImages([await fileOf(img)]);
      else if (txt) { el.setRangeText(txt, from, to, "end"); text = el.value; }
    }).catch((err) => (pasteErr = "couldn't read the clipboard: " + err));
  }
  const fileOf = async (img: { media: string; data: string }) =>
    new File([await (await fetch(`data:${img.media};base64,${img.data}`)).blob()], "pasted.png", { type: img.media });
  // Images dropped anywhere on the chat. The desktop app's WebKit may give only the files' URIs:
  // the app reads those.
  const IMG = /\.(png|jpe?g|gif|webp|bmp|tiff?|avif|heic)$/i;
  function onDrop(e: DragEvent) {
    const files = [...(e.dataTransfer?.files ?? [])].filter((f) => f.type.startsWith("image/"));
    if (files.length) { e.preventDefault(); addImages(files); return; }
    const uris = (e.dataTransfer?.getData("text/uri-list") || e.dataTransfer?.getData("text/plain") || "")
      .split(/\r?\n/).map((s) => s.trim()).filter((s) => s && !s.startsWith("#") && IMG.test(s));
    const desk = window.cockpitDesktop;
    if (!uris.length || !desk?.fileImage) return;
    e.preventDefault();
    pasteErr = "";
    Promise.all(uris.map((u) => desk.fileImage!(u))).then(async (imgs) => {
      const ok = imgs.filter((i): i is { media: string; data: string } => !!i?.data);
      if (ok.length < imgs.length) pasteErr = "couldn't read that image";
      if (ok.length) addImages(await Promise.all(ok.map(fileOf)));
    }).catch((err) => (pasteErr = "couldn't read the image: " + err));
  }
  async function loadUsage() { try { usage = await api.get<Usage>(base + "usage"); } catch {} }
  export function toggleHistory() { showList(); }
  $effect(() => { listOpen = !!list; });
  async function showList() {
    if (list) { list = null; return; }
    // Show the names already known at once (no "loading…" flash, no title flicker), then refresh.
    list = names;
    find = "";
    await tick();
    findEl?.focus();
    await refreshList();
  }
  let find = $state(""), findEl = $state<HTMLInputElement>();
  const found = $derived.by(() => {
    const q = find.trim().toLowerCase();
    return (list ?? []).filter((s) => !q || `${s.title} ${s.preview} ${s.branch ?? ""}`.toLowerCase().includes(q));
  });
  // Never left on "loading…": once asked, the list is either there (maybe empty) or says why not.
  async function refreshList() {
    try { const l = await api.get<ChatSession[]>(base + "sessions"); names = Array.isArray(l) ? l : []; listErr = ""; if (list) list = names; }
    catch (e) { listErr = String(e instanceof Error ? e.message : e); }
    listed = true;
  }
  // Agents started here whose conversation Claude Code doesn't list yet (no transcript so far).
  const unlisted = $derived(list ? others.filter((a) => !a.session || !list!.some((s) => s.id === a.session)) : []);
  const nameOf = (id: string | null) => (id && names.find((x) => x.id === id)?.title) || (id ? "Chat" : "New chat");
  async function openSession(id: string) {
    list = null;
    const r = await api.post<{ pane?: number }>(base + "open", { pane, id });
    if (r?.pane != null) chatFocus.pane = r.pane;
  }
  // The conversation's name ("Chat 3", or its /rename title), looked up once when it changes
  // (a new conversation isn't listed until its first reply: asked again when a turn ends).
  let names = $state<ChatSession[]>([]);
  let listed = $state(false), listErr = $state(""); // asked at least once: an empty list then means no conversations yet
  const namedFor = new Set<string>();
  $effect(() => {
    const unknown = mine.flatMap((a) => (a.session && !namedFor.has(a.session) ? [a.session] : []));
    if (!unknown.length) return;
    for (const s of unknown) namedFor.add(s);
    if (untrack(() => unknown.some((s) => !names.some((x) => x.id === s)))) refreshList();
  });
  // Deleting a past conversation: one click.
  async function remove(id: string) {
    const r = await api.post<{ error?: string }>(base + "delete", { id }).catch((e) => ({ error: String(e) }));
    if (!r?.error) await refreshList();
  }

  const k = (n: number) => (n >= 1e6 ? (n / 1e6).toFixed(n % 1e6 ? 1 : 0) + "M" : n >= 1000 ? Math.round(n / 1000) + "k" : String(n));
  const ago = (ms: number) => {
    const s = (Date.now() - ms) / 1000;
    return s < 90 ? "just now" : s < 3600 ? Math.round(s / 60) + " min ago" : s < 86400 ? Math.round(s / 3600) + " h ago" : s < 86400 * 14 ? Math.round(s / 86400) + " d ago" : new Date(ms).toLocaleDateString();
  };
  const resets = (iso: string | null) => {
    if (!iso) return "";
    const m = Math.max(0, (new Date(iso).getTime() - Date.now()) / 60000);
    return "resets in " + (m < 90 ? Math.round(m) + " min" : m < 48 * 60 ? Math.round(m / 60) + " h" : Math.round(m / 1440) + " days");
  };
  const level = (pct: number) => (pct >= 90 ? "bad" : pct >= 70 ? "warn" : "");
  const toolIcon: Record<string, string> = { running: "<span class='spin'></span>", ok: "<span class=ok>✓</span>", error: "<span class=bad>✗</span>" };
  // The projects still to describe: loaded, with code (a folder of configs has nothing for
  // .cockpit/), and no diagram yet. In a workspace, each in its own .cockpit/, and how they fit
  // together; the chat is the viewed project's (each project's server has its own).
  // "Don't ask again": projects the owner doesn't want described, by path, never offered again.
  let skipped = $state<string[]>((() => { try { return JSON.parse(store.get("cockpit-no-describe", "[]")); } catch { return []; } })());
  const todoP = $derived(projects.filter((p) => p.L.project && p.L.code && !p.L.diagrams.length && !skipped.includes(p.path)));
  const todo = $derived(todoP.map((p) => p.name));
  const skip = () => { skipped = [...skipped, ...todoP.map((p) => p.path)]; store.set("cockpit-no-describe", JSON.stringify(skipped)); };
  const fresh = $derived(!bare && todo.length > 0);
  const inWs = $derived((S.workspace?.projects.length ?? 0) > 1);
  const describe = () => post("send", { text: inWs
    ? `Describe ${todo.length === 1 ? "the project " + todo[0] : "the projects " + todo.join(", ")} of this workspace, each in its own .cockpit/: the summary, the features, and the diagrams that best explain how it works, as many as each one needs. Then ${S.workspace?.system ? "add to" : "write"} how ${todo.length === 1 ? "it fits with the others" : "they fit together"} in the workspace's SYSTEM.md. Don't change the code.`
    : "Describe this project in .cockpit/: the summary, the features, and the diagrams that best explain how it works, as many as this project needs. Don't change the code." });
</script>

<svelte:window onpointerdown={unpin} onkeydown={(e) => { if (e.key === "Escape") { pinned = false; list = null; } }} />

{#snippet copyMark()}<Icon name="git-branch" size={12} class="ccopyi" />{/snippet}

<section class="chat" class:hide={hidden} class:compact data-pane={pane} role="presentation" onfocusin={() => { if (base === "api/chat/") chatFocus.pane = pane; }} ondrop={onDrop}>
  {#if !bare && titled}
  <div class="ctools">
    <span class="ctitle" title={me?.preview || "A new conversation"}>
      {#if me?.asking}<span class="cstate asking" title="Waiting for you">!</span>{:else if me?.busy}<span class="spin"></span>{/if}{#if me?.copy}<span class="cmark" title="Works in its own copy of the project">{@render copyMark()}</span>{/if}<span class="ctname">{nameOf(session)}</span>
    </span>
    <span class="grow"></span>
    <span class="chist" bind:this={titleEl}>
      {#if others.length}<span class="cagents" class:asking={othersAsking > 0} title={othersAsking ? `${othersAsking} with no tab waiting for you` : `${others.length} more working, with no tab`}>{#if othersAsking}!{:else}<span class="spin"></span>{/if}{others.length}</span>{/if}
      <IconButton label="History: your conversations in this project" icon="history" on={!!list} onclick={showList} />
    </span>
    <IconButton label="Split: another chat below, in this tab" icon="rows-2" onclick={() => post("split")} />
    {#if closable}<IconButton label="Close this pane (its conversation stays in the history, and keeps working if it is)" icon="x" onclick={() => post("close")} />{/if}
  </div>
  {/if}
  {#if list}
    <!-- in the messages' place, not floating over them: WebKitGTK drew a scroller in a floating,
         shadowed box through a resampled layer (blurry text) -->
    <div class="clist" bind:this={listEl}>
      <input class="cfind" type="search" placeholder="Search conversations" aria-label="Search conversations" bind:this={findEl} bind:value={find}
        onkeydown={(e) => { if (e.key === "Enter" && found.length) openSession(found[0].id); }} />
      <div class="clscroll">
      {#if !list.length && !unlisted.length}<p class="muted">{!listed ? "loading…" : listErr ? "Couldn't list the conversations: " + listErr : "No conversations yet."}</p>
      {:else if find.trim() && !found.length}<p class="muted">Nothing matches.</p>{/if}
      {#each find.trim() ? [] : unlisted as a (a.session ?? a.preview)}
        <div class="csrow"><button class="csess" disabled={!a.session} onclick={() => a.session && openSession(a.session)} title={a.preview}>
          <span class="cst">New chat<span class="muted cwhen">{" · "}{a.asking ? "waiting for you" : "working"}</span></span>
          {#if a.preview}<span class="muted cprev">{a.preview}</span>{/if}
        </button><span class="cstate" class:asking={a.asking}>{#if a.asking}!{:else}<span class="spin"></span>{/if}</span></div>
      {/each}
      {#each found as s (s.id)}
        <div class="csrow" class:raised={s.id === session}>
          <button class="csess" class:on={s.id === session} onclick={() => openSession(s.id)} title={s.preview}>
            <span class="cst">{s.title}<span class="muted cwhen">{" · "}{s.asking ? "waiting for you" : s.busy ? "working" : ago(s.at)}{s.branch ? " · " + s.branch : ""}{s.here ? "" : " · terminal"}</span></span>
            {#if s.preview}<span class="muted cprev">{s.preview}</span>{/if}
          </button>
          {#if s.copy}<span class="cmark muted" title="Has changes to bring in">{@render copyMark()}</span>{/if}
          {#if s.busy || s.asking}<span class="cstate" class:asking={s.asking}>{#if s.asking}!{:else}<span class="spin"></span>{/if}</span>{/if}
          {#if !s.busy && !agents.some((a) => a.session === s.id && a.tab != null)}
            <button class="cdel" onclick={() => remove(s.id)} title="Delete this conversation for good (Claude Code's copy too)" aria-label="Delete this conversation">
              <Icon name="trash-2" size={12} /></button>
          {/if}
        </div>
      {/each}
      </div>
    </div>
  {/if}
   <div class="msgs" class:hide={!!list} bind:this={msgs} onscroll={() => (near = msgs.scrollHeight - msgs.scrollTop - msgs.clientHeight < 60)}>
    {#each items as it (it.id)}
      {#if it.kind === "user"}<div class="cuser">{#if it.chips?.length}<div class="cchips">{#each it.chips as c}<span class="cchip">{c}</span>{/each}</div>{/if}{#if it.thumbs?.length || it.images}<div class="cthumbs">{#each it.thumbs ?? [] as t}<img src={t} alt="pasted" />{:else}<span class="muted">🖼 image</span>{/each}</div>{/if}{it.text}</div>
      {:else if it.kind === "text"}{#if it.text}{@const [kept, rest] = mdGrowing(it.id, it.text, resolve)}<div class="ctext" onclick={clickRef} role="presentation">{@html kept}{@html rest}</div>{/if}
      {:else if it.kind === "tool"}
        <div class="ctool" class:sub={it.sub}>
          {@html toolIcon[it.status] ?? ""}
          {#if it.detail || it.output}
            <details><summary>{it.title}</summary>{#if it.detail}<pre>{it.detail}</pre>{/if}{#if it.output}<pre>{it.output}</pre>{/if}</details>
          {:else}<span>{it.title}</span>{/if}
          <!-- how long: counting while it runs (from 3 s), kept on the long ones once done -->
          {#if it.status === "running" && busy && clock - Date.parse(it.at) >= 3000}<small class="cdur">{dur(clock - Date.parse(it.at))}</small>
          {:else if it.status !== "running" && Number(it.ms) >= 10000}<small class="cdur">{dur(Number(it.ms))}</small>{/if}
          {#if it.file}<button class="chip" onclick={() => openFile(it.file)}>open</button>{/if}
        </div>
      {:else if it.kind === "ask"}
        <div class="cask {it.status}">
          <div class="kicker">{it.status === "waiting" ? "the agent asks" : it.status === "expired" ? "no answer: declined" : it.status}</div>
          <div class="mono">{it.title}</div>
          {#if it.reason}<p class="muted">{it.reason}</p>{/if}
          {#if it.detail}<p class="muted">{it.detail}</p>{/if}
          {#if it.status === "waiting"}<div class="crow"><button onclick={() => post("answer", { id: it.id, allow: true })}>Allow</button><button onclick={() => post("answer", { id: it.id, allow: false })}>Deny</button></div>{/if}
        </div>
      {:else if it.kind === "done"}
        <div class="cdone">{#if it.error}<span class="bad">{it.error}</span> · {/if}{it.ms ? Math.round(it.ms / 1000) + " s" : ""}</div>
      {:else if it.kind === "note"}
        <div class="cnote" class:bad={it.error}>{it.text}{#if it.detail}<details><summary>why</summary><pre>{it.detail}</pre></details>{/if}</div>
      {/if}
    {:else}
      <div class="cempty">
        {#if fresh}<p class="muted" title={inWs && todo.length > 1 ? todo.join(", ") : undefined}>{!inWs ? "No description yet." : todo.length === 1 ? `${todo[0]} has no description yet.` : `${todo.length} projects have no description yet.`}</p>
          <div class="crow"><button onclick={describe}>{!inWs ? "Describe this project" : todo.length === 1 ? "Describe " + todo[0] : `Describe the ${todo.length} projects`}</button>
            <button class="link" title="Stop asking to describe {todo.length === 1 && inWs ? todo[0] : 'these'}" onclick={skip}>Don't ask again</button></div>{/if}
      </div>
    {/each}
  </div>
  <form class="composer" onsubmit={(e) => { e.preventDefault(); send(); }}>
    <!-- its own copy of the project: what it changed there, to bring into your files -->
    {#if own && (own.doing || own.files.length || busy)}
      <div class="ccopy" class:clash={own.clash.length > 0}>
        <div class="ccopyh">
          {#if own.doing}<span class="spin"></span><span class="ccopyt muted">{own.doing}…</span>
          {:else if own.status === "discarded"}<span class="ccopyt muted">discarded {own.files.length} file{own.files.length === 1 ? "" : "s"}</span>
            <span class="grow"></span><button type="button" class="ccopyb" onclick={() => onCopy("undo")}>Undo</button>
          {:else}
            <button type="button" class="ccopyt" disabled={!own.files.length} aria-expanded={copyOpen} onclick={() => (copyOpen = !copyOpen)} title="What it changed in its own copy of the project. Your files don't have it yet.">
              {@render copyMark()}
              <span>{own.clash.length ? `${own.clash.length} file${own.clash.length > 1 ? "s" : ""} clash${own.clash.length > 1 ? "" : "es"}` : !own.files.length ? "own copy" : `${own.files.length} file${own.files.length > 1 ? "s" : ""}${busy ? " so far" : " to bring in"}`}</span>
              {#if own.files.length}<span class="gnum"><i class="a">+{added}</i>{#if removed}<i class="d">−{removed}</i>{/if}</span><span class="chev muted" aria-hidden="true">{copyOpen ? "▾" : "▸"}</span>{/if}
            </button>
            <span class="grow"></span>
            {#if !busy && own.files.length}
              <button type="button" class="ccopyb" disabled={background.length > 0} onclick={() => onCopy("discard")} title="Throw its changes away (you can undo it until your next message)">Discard</button>
              {#if own.clash.length}<button type="button" class="commitbtn" onclick={() => onCopy("fix")} title="Merges your files into its copy, and asks the agent to resolve what clashes">Ask it to fix</button>
              {:else}<button type="button" class="commitbtn" disabled={background.length > 0} onclick={() => onCopy("bring")} title={background.length ? "Its background jobs are still running" : "Put its changes into your files, not committed. Its copy is then deleted."}>Bring in</button>{/if}
            {/if}
          {/if}
        </div>
        {#if copyErr}<div class="bad ccopye">{copyErr}</div>{/if}
        {#if copyOpen && own.status === "open" && own.files.length}
          <div class="ccopyl">
            {#each own.files as f (f.path)}
              <div class="gitrow"><button type="button" class="gitfile" title="What it changed in {f.path}" onclick={() => openCopyDiff(own!.id, f.path)}><span class="mark {f.st}">{f.st}</span><span class="gname" class:gdel={f.st === "D"}>{f.path.split("/").pop()}</span><span class="gdir">{f.path.split("/").slice(0, -1).join("/")}</span>
                {#if own.clash.includes(f.path)}<span class="bad cclash">clashes</span>{/if}<span class="gnum"><i class="a">+{f.added}</i>{#if f.removed}<i class="d">−{f.removed}</i>{/if}</span></button></div>
            {/each}
          </div>
        {/if}
      </div>
    {/if}
    <!-- what the agent left running in the background, until it ends -->
    {#if background.length}
      <div class="cbg">
        {#each background as b (b.id)}
          <div class="muted"><span class="spin"></span><span class="cbgt" title={b.description}>in the background: {b.description}</span><small class="cdur">{dur(clock - Date.parse(b.since))}</small></div>
        {/each}
      </div>
    {/if}
    <!-- the message box: what goes with the message (chips, pasted images) inside it, above the text;
         a click on its empty part puts the cursor in the text -->
    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
    <div class="cinput" onclick={(e) => { if (e.target === e.currentTarget) ta?.focus(); }}>
    {#if images.length || pasteErr}
      <div class="cthumbs pending">
        {#each images as img, i}<span class="cthumb"><img src={img.thumb} alt="pasted" /><button type="button" title="Remove" aria-label="Remove image" onclick={() => (images = images.filter((_, j) => j !== i))}>×</button></span>{/each}
        {#if pasteErr}<span class="bad">{pasteErr}</span>{/if}
      </div>
    {/if}
    <textarea onpaste={onPaste} rows={compact ? 1 : 3} bind:this={ta} bind:value={text} placeholder="Ask the agent…"
      onkeydown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); } else if (e.key === "Backspace" && !text && attached.length) { e.preventDefault(); attached = attached.slice(0, -1); } }}></textarea>
      {#if attached.length || shownView || offeredView}
      <div class="cchips pending">
        {#if shownView}<span class="cchip cview" title={"Sent with your message, so the agent knows what \"this\" is:\n\n" + shownView.text.split("\n").slice(1).join("\n")}>{shownView.label}<button type="button" title="Don't send it" aria-label="Don't send what's open" onclick={() => (skipView = shownView!.key)}><Icon name="x" size={10} /></button></span>
        {:else if offeredView}<button type="button" class="cchip cadd" title="Send what's open with your message" onclick={() => { skipView = ""; sentView = ""; }}>+ {offeredView.label}</button>{/if}
        {#each attached as a, i (a.label)}<span class="cchip" class:bad={a.bad} title={a.text.length > 1500 ? a.text.slice(0, 1500) + "\n…" : a.text}>{a.label}<button type="button" title="Remove" aria-label="Remove" onclick={() => (attached = attached.filter((_, j) => j !== i))}><Icon name="x" size={10} /></button></span>{/each}
      </div>
      {/if}
    </div>
    <div class="crow">
      {#if busy}<span class="muted cwork"><span class="spin"></span>working…</span>{/if}
      <span class="grow"></span>
      {#if !bare && models.length > 1}<Menu up label="Model the agent answers with" value={model} options={models} onpick={(m) => { model = m; post("model", { model }); }} />{/if}
      <!-- how full the context is: a ring by "send"; hovering shows the numbers and plan usage, a click keeps them open -->
      {#if !bare}
      <span class="ctx" bind:this={ctxEl} role="group" onmouseenter={() => (hover = true)} onmouseleave={() => (hover = false)}>
        <button type="button" class="ring {ctxPct == null ? '' : level(ctxPct)}" onclick={() => (pinned = !pinned)}
          aria-label={context ? `Context ${Math.round(ctxPct ?? 0)}% used; plan usage` : "Context and plan usage"} aria-expanded={hover || pinned}>
          <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true">
            <circle class="track" cx="10" cy="10" r="7.5" />
            {#if ctxPct != null}<circle class="fill" cx="10" cy="10" r="7.5" pathLength="100" stroke-dasharray="{Math.max(1, ctxPct)} 100" transform="rotate(-90 10 10)" />{/if}
          </svg>
        </button>
        {#if hover || pinned}
          <div class="ctxpop">
            <div class="ctxline">
              {#if context}<b>{Math.round(ctxPct ?? 0)}%</b> of context: {k(context.used)} / {k(context.max)} tokens. Near the end, Claude Code compacts it.
              {:else}Context size shows after the agent's next reply.{/if}
            </div>
            {#if usage?.windows?.length}
              <div class="meters">
                {#each usage.windows as w (w.name)}
                  <div class="meter" title="{w.pct}% of the {w.name} limit used, {resets(w.resets)}">
                    <span class="mlabel">{w.name}</span>
                    <span class="bar"><i style="width:{Math.min(100, w.pct)}%" class={level(w.pct)}></i></span>
                    <span class="mval">{Math.round(w.pct)}%</span>
                  </div>
                {/each}
              </div>
              <div class="ctxnote">Your {usage.plan ?? "Claude"} plan</div>
            {/if}
          </div>
        {/if}
      </span>
      {/if}
      <!-- one round button in a fixed spot: stop while the agent works and nothing is typed, send otherwise
           (a message typed mid-turn reaches the agent while it works) -->
      {#if busy && !text.trim() && !images.length}
        <button type="button" class="csend stop" onclick={() => post("stop")} title="Stop the agent" aria-label="Stop the agent">
          <Icon name="square" size={10} fill />
        </button>
      {:else}
        <button type="submit" class="csend" disabled={!text.trim() && !images.length} title="Send (Enter)" aria-label="Send">
          <Icon name="arrow-up" size={16} weight={2} />
        </button>
      {/if}
    </div>
  </form>
</section>
