<script lang="ts">
  // What the agent found in the review (src/findings.ts), in the git panel's Review tab. j k go from
  // one to the next, showing it in the code; Enter goes into the code, x dismisses, u brings the
  // last one back, F has the agent fix it (not f: a stray ]f would start it), a asks about it.
  import type { Snippet } from "svelte";
  import { api } from "../lib/code";
  import { askFinding, dismissFinding, fixFinding, picked, showFinding, undoDismiss } from "../lib/findings.svelte";
  import type { Project } from "../lib/projects.svelte";
  import { focusEditor, plural } from "../lib/state.svelte";
  import type { Finding } from "../lib/types";

  let { p, head }: { p: Project; head: Snippet<[string, number, Snippet?]> } = $props();
  const F = $derived(p.L.review!.findings);
  let el: HTMLElement | undefined = $state();
  let failed = $state("");
  async function run() {
    failed = "";
    const r = await api.post(p.base + "api/review/findings", { stop: !!F.busy }).catch((e) => ({ error: String(e) }));
    if (r?.error) failed = r.error;
  }
  const rows = () => [...(el?.querySelectorAll<HTMLElement>(".fnd") ?? [])];
  function keys(e: KeyboardEvent, f: Finding, i: number) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const go = (k: number) => { const n = F.list[k]; if (n) { rows()[k]?.focus(); showFinding(p, n); } };
    if (e.key === "j" || e.key === "ArrowDown") go(i + 1);
    else if (e.key === "k" || e.key === "ArrowUp") go(i - 1);
    else if (e.key === "Enter") { showFinding(p, f); focusEditor(); }
    else if (e.key === "x") { go(F.list[i + 1] ? i + 1 : i - 1); void dismissFinding(p, f.id); }
    else if (e.key === "u") void undoDismiss(p);
    else if (e.key === "F") fixFinding(p, f);
    else if (e.key === "a") askFinding(p, f);
    else return;
    e.preventDefault();
  }
  const ran = $derived(F.at ? [`Look again. Last: ${new Date(F.at).toLocaleString()}`, F.dropped ? `${plural(F.dropped, "other")} didn't hold when checked` : ""].filter(Boolean).join("\n") : "Have the agent look for what this change breaks");
</script>

{#snippet again()}<button class="gall" onclick={run} title={F.busy ? "Stop" : ran}>{F.busy ? "stop" : F.at ? "↻" : "run"}</button>{/snippet}
{@render head("findings", F.list.length, again)}
{#if F.busy}<div class="gempty"><span class="spin"></span> {F.busy}…</div>
{:else if failed || F.error}<div class="gempty err">{failed || F.error}</div>
{:else if F.at && !F.list.length}<div class="gempty">nothing found</div>{/if}
{#if F.skipped.length && !F.busy}<div class="gempty" title={F.skipped.join("\n")}>{plural(F.skipped.length, "file")} not read, the change is too large</div>{/if}
<div class="gsec" bind:this={el} hidden={!F.list.length}>
  {#each F.list as f, i (f.id)}
    <div class="gitrow fndrow" class:sel={picked.id === f.id} class:gone={f.gone}>
      <button class="gitfile fnd" onclick={() => showFinding(p, f)} onkeydown={(e) => keys(e, f, i)} title={f.when.replaceAll("`", "")}>
        <span class="mrdot {f.severity === 'breaks' ? 'bad' : 'warn'}"></span><span>{#each f.claim.split("`") as t, k}{#if k % 2}<code>{t}</code>{:else}{t}{/if}{/each}</span>
        <span class="gdir">{f.path.split("/").pop()}:{f.line}{f.gone ? " · line changed" : ""}</span>
      </button>
    </div>
  {/each}
</div>
