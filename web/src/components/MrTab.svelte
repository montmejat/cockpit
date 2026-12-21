<script lang="ts">
  // The Merge requests tab: the open MRs of every project of the workspace, in full (MrList.svelte).
  // Reviewing one checks it out in its project and starts the review, as the git panel's picker
  // does, then shows the git panel on that project, where the review's files and discussions are.
  import MrList from "./MrList.svelte";
  import { api } from "../lib/code";
  import { pickGit, ui } from "../lib/state.svelte";
  import type { Project } from "../lib/projects.svelte";
  import type { TrackedMr } from "../lib/types";

  let busy = $state(""), err = $state("");
  async function review(m: TrackedMr, p: Project) {
    if (busy) return;
    busy = `checking out ${m.source}${p.here ? "" : " in " + p.name}…`; err = "";
    const r = await api.post(p.base + "api/review/start", { mr: m }).catch((e) => ({ error: String(e) }));
    busy = "";
    if (r?.error) err = r.error; else { pickGit(p.name); ui.side = "git"; } // the git panel on its project
  }
</script>

<div class="dbody mrtab">
  {#if busy}<p class="mrbusy"><span class="spin"></span> {busy}</p>{/if}
  {#if err}<pre class="err mrerr">{err}</pre>{/if}
  <MrList onpick={review} />
</div>
