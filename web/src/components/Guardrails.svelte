<script lang="ts">
  // The guardrails tab: what keeps the agents' work right in this project (src/guardrails.ts). The
  // rules stand in layers, strongest at the top: what the design makes impossible, what checks
  // catch without running the program, what checks see by running it, and what is only written
  // down. With each, the CI jobs that do the same. Below,
  // what each agent reads here and when, then the checks with their last result. Nothing here changes the project: "set up" and
  // "harden" ask the chat's agent, which keeps everything in .cockpit/.
  import { api } from "../lib/code";
  import { mapTab, openFile as openPageFile, plural, sendToChat } from "../lib/state.svelte";
  import { many, projectNamed, projects } from "../lib/projects.svelte";
  import Tab from "./ui/Tab.svelte";
  // In a workspace, a tab per project, the map's one first picked; each is asked through its server.
  let pick = $state<string | null>(null);
  const p = $derived(projectNamed(pick ?? mapTab().project));
  const openFile = (f: string, line?: number) => openPageFile(p.prefix + f, line);
  let strip = $state<HTMLElement>();
  function stepTab(e: KeyboardEvent) {
    const to = { h: -1, l: 1, ArrowLeft: -1, ArrowRight: 1 }[e.key], i = projects.indexOf(p);
    if (!to || e.ctrlKey || e.metaKey || e.altKey || !projects[i + to]) return;
    e.preventDefault();
    show(projects[i + to].name);
    strip?.querySelectorAll<HTMLElement>("[role=tab]")[i + to]?.focus();
  }
  function show(name: string) { pick = name; open = {}; trustErr = ""; }
  import type { AgentDoc, CheckResult, Layer, Rule, When } from "../lib/types";

  const LAYERS: { id: Layer; name: string; says: string }[] = [
    { id: "design", name: "Design", says: "the code makes the wrong thing impossible" },
    { id: "static", name: "Static checks", says: "found without running the program: types, lint, tests" },
    { id: "verification", name: "Verification", says: "found by running the program and looking" },
    { id: "prose", name: "Prose", says: "only written down: an agent may not follow it" },
  ];
  const g = $derived(p.L.guardrails);
  const WHEN: Record<When, string> = { always: "always", file: "by file", relevant: "if relevant", look: "" };
  // Cursor's rules by their name; the notes Claude keeps outside the project by what they are.
  const short = (d: AgentDoc) => (d.path.startsWith("~/.claude/projects/") ? "MEMORY.md" : d.path.replace(/^\.cursor\/rules\/(.*)\.mdc$/, "$1"));
  // j k from row to row, l and h unfold and fold a folder (Enter opens).
  let reads = $state<HTMLElement>();
  function keys(e: KeyboardEvent) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const rows = [...(reads?.querySelectorAll<HTMLElement>("button") ?? [])], i = rows.indexOf(e.target as HTMLElement), dir = rows[i]?.dataset.dir;
    if (e.key === "j" || e.key === "ArrowDown") rows[i + 1]?.focus();
    else if (e.key === "k" || e.key === "ArrowUp") rows[i - 1]?.focus();
    else if (dir && e.key === "l") open[dir] = true;
    else if (dir && e.key === "h") { open[dir] = false; reads?.querySelector<HTMLElement>(`button[data-dir="${CSS.escape(dir)}"]`)?.focus(); }
    else return;
    e.preventDefault();
  }
  let open = $state<Record<string, boolean>>({}); // the folders of documents you unfolded
  const on = $derived(g.on ? g : null);
  const rulesIn = (l: Layer) => on?.rules.filter((r) => r.layer === l) ?? [];
  const result = (id: string): CheckResult | undefined => on?.results[id];
  const isRunning = (id: string) => !!on?.running.includes(id);
  const nameOf = (id: string) => on?.checks.find((c) => c.id === id)?.name ?? id;
  const passing = $derived(on ? on.checks.filter((c) => result(c.id)?.ok).length : 0);
  const unused = $derived(on ? on.checks.filter((c) => !on.rules.some((r) => r.checks?.includes(c.id))) : []);

  // A rule holds if every check behind it passed last time.
  function ruleState(r: Rule): "ok" | "bad" | "never" | "prose" {
    if (r.layer === "prose" || !r.checks?.length) return "prose";
    const rs = r.checks.map(result);
    if (rs.some((x) => x && !x.ok)) return "bad";
    return rs.every((x) => x?.ok) ? "ok" : "never";
  }
  function ago(iso: string) {
    const s = (Date.now() - Date.parse(iso)) / 1000;
    return s < 60 ? "just now" : s < 3600 ? `${Math.round(s / 60)} min ago` : s < 86400 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} d ago`;
  }
  const dur = (ms: number) => (ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`);

  const run = (ids?: string[]) => api.post(p.base + "api/guardrails/run", { ids });
  // Checks are commands from the project: none run until you've trusted them as they are now.
  const untrusted = $derived(!!on && !on.trusted);
  let trustErr = $state("");
  async function trustThem() {
    trustErr = "";
    const r = await api.post<{ error?: string }>(p.base + "api/guardrails/trust", { runs: on!.checks.map((c) => c.run) }).catch((e) => ({ error: String(e) }));
    if (r?.error) trustErr = r.error;
  }
  // The chat is the window's project's: about another one, it is told which.
  const ask = (text: string) => sendToChat(p.here ? text : `In the workspace's project ${p.name} (${p.path}), not this one: ${text}`);
  const setUp = () => ask(
    "Set up guardrails for this project: read the guide in your brief, then write .cockpit/guardrails.json with checks that use the tools this project already has " +
    "(its type checker, linter, tests, build), and the rules you can see it already follows, each with why and its layer. Only .cockpit/: don't change the project's setup. " +
    "Run each check once to see that it works, and tell me which ones already fail.");
  const harden = (r: Rule) => ask(
    `The guardrail rule "${r.id}" (${r.rule}) is only prose. Make it enforced: as a check in .cockpit/guardrails.json (a script in .cockpit/checks/ if it needs one, using only what the project already has), or by design if the code can make it impossible. ` +
    `Its error message should say what to do instead. Then move the rule to its new layer.`);
</script>

<!-- when an agent gets a document; amber when the other one gets it and this one doesn't -->
{#snippet when(d: AgentDoc, w: When, other: When)}
  {@const none = w === "file" && d.hits === 0}
  {@const gap = w === "look" && other !== "look" && d.inside && !d.path.startsWith(".cockpit/")}
  <span class="w-{w}" class:gap class:bad={none} title={w === "file" ? d.globs?.join("\n") : undefined}>{gap ? "not loaded" : none ? "no such file" : w === "file" ? plural(d.hits ?? 0, "file") : WHEN[w]}</span>
{/snippet}

<section id="guardrails">
  <div class="ghead">
    <h2>Guardrails</h2>
    {#if many}
      <!-- svelte-ignore a11y_interactive_supports_focus -->
      <div class="segs" role="tablist" bind:this={strip} onkeydown={stepTab}>
        {#each projects as x (x.name)}<Tab on={x === p} title={x.path} onselect={() => show(x.name)}>{x.name}</Tab>{/each}
      </div>
    {/if}
    {#if on}
      <span class="muted">{on.rules.length} rule{on.rules.length === 1 ? "" : "s"} · <b class={passing === on.checks.length ? "okc" : "bad"}>{passing}/{on.checks.length}</b> checks pass</span>
      <span class="grow"></span>
      <button onclick={() => run()} disabled={on.running.length > 0 || untrusted}>{on.running.length ? "running…" : "Run all checks"}</button>
    {:else}
      <span class="grow"></span>
      <button onclick={setUp} title="Only in .cockpit/: nothing else in the project changes">Ask the agent to set them up</button>
    {/if}
  </div>

  {#if on && untrusted}
    <div class="gtrust">
      <p><b>These checks haven't run.</b> Each one is a shell command from this project's <code>.cockpit/guardrails.json</code>, and they're new to cockpit or changed since you last trusted them (a pull, another branch). Read them, then let them run:</p>
      <ul>{#each on.checks as c (c.id)}<li><b>{c.name}</b> <code>{c.run}</code></li>{/each}</ul>
      <button onclick={trustThem}>Trust and run them</button>
      {#if trustErr}<span class="bad">{trustErr}</span>{/if}
    </div>
  {/if}
  {#if on?.problems.length}
    <ul class="gproblems">{#each on.problems as p}<li class="bad"><b>{p.where}</b>: {p.problem}</li>{/each}</ul>
  {/if}

  <div class="pyramid">
    {#each LAYERS as l, i (l.id)}
      {@const rs = rulesIn(l.id)}
      {@const ci = g.told.ci.filter((j) => j.layer === l.id)}
      <div class="band b-{l.id}" style:--w="{100 - i * 9}%">
        <div class="bhead"><b>{l.name}</b><span class="muted">{l.says}</span><span class="grow"></span><span class="muted">{rs.length || ""}</span></div>
        {#if rs.length}
          <div class="rules">
            {#each rs as r (r.id)}
              {@const st = ruleState(r)}
              <details class="rule r-{st}">
                <summary>
                  <span class="rdot" title={st === "ok" ? "holds: its checks passed" : st === "bad" ? "broken: a check behind it fails" : st === "never" ? "its checks haven't run yet" : "nothing checks it"}></span>
                  <span class="rtext">{r.rule}</span>
                  {#each r.checks ?? [] as c}<span class="cchip" class:ok={result(c)?.ok} class:bad={result(c) && !result(c)?.ok}>{nameOf(c)}</span>{/each}
                </summary>
                <p class="why"><span class="muted">why</span> {r.why}</p>
                <p class="muted rmeta">{r.id}{r.since ? " · since " + r.since : ""}
                  {#if r.layer === "prose"}<button class="link" onclick={() => harden(r)}>harden it →</button>{/if}</p>
              </details>
            {/each}
          </div>
        {/if}
        {#if ci.length}
          <div class="files">
            <span class="muted">CI</span>
            {#each ci as j (j.file + j.name)}<button class="chip" class:weak={!!j.note} title={j.file} onclick={() => openFile(j.file, j.line)}>{j.name}{#if j.note}<span class="muted">&nbsp;· {j.note}</span>{/if}</button>{/each}
          </div>
        {/if}
      </div>
    {/each}
  </div>

  <h4>What agents read</h4>
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="reads" bind:this={reads} onkeydown={keys}>
    <span></span><span></span><span class="muted">Claude</span><span class="muted">Cursor</span>
    {#each g.told.docs as d (d.path)}
      {#if d.inside}<button class="link" title="{d.path} · {d.lines} lines" onclick={() => openFile(d.path)}>{short(d)}</button>{:else}<span class="rpath" title="{d.path} · {d.lines} lines">{short(d)}</span>{/if}
      <span class="rsays" title={d.says}>{d.says}</span>
      {@render when(d, d.claude, d.cursor)}
      {@render when(d, d.cursor, d.claude)}
    {/each}
    {#each g.told.folders as f (f.dir)}
      <button class="link" data-dir={f.dir} aria-expanded={!!open[f.dir]} onclick={() => (open[f.dir] = !open[f.dir])}>{f.dir}/ <span class="muted">{f.docs.length}</span></button>
      <span class="rsays" title={f.says}>{f.says}</span>
      <span></span><span></span>
      {#if open[f.dir]}{#each f.docs as d (d.path)}
        <button class="link rsub" data-dir={f.dir} title={d.path} onclick={() => openFile(d.path)}>{d.path.slice(f.dir.length + 1)}</button><span class="rsays rwide" title={d.says}>{d.says}</span>
      {/each}{/if}
    {/each}
  </div>

  {#if on?.checks.length}
    <h4>Checks</h4>
    <div class="checks">
      {#each on.checks as c (c.id)}
        {@const r = result(c.id)}
        <details class="check" open={!!r && !r.ok}>
          <summary>
            <span class="cst" class:ok={r?.ok} class:bad={r && !r.ok} class:spin={isRunning(c.id)}>{isRunning(c.id) ? "◌" : !r ? "·" : r.ok ? "✓" : "✗"}</span>
            <b>{c.name}</b><code class="muted" title={c.run}>{c.run}</code><span class="grow"></span>
            {#if r}<span class="muted">{ago(r.at)} · {dur(r.ms)}</span>{:else}<span class="muted">never run</span>{/if}
            <button onclick={(e) => { e.preventDefault(); run([c.id]); }} disabled={isRunning(c.id) || untrusted}>run</button>
          </summary>
          {#if r?.output}<pre>{r.output}</pre>{/if}
          {#if unused.includes(c)}<p class="muted hint">No rule names this check yet.</p>{/if}
        </details>
      {/each}
    </div>
  {/if}
</section>
