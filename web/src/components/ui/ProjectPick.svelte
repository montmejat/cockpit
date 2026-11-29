<script lang="ts">
  // Which of the workspace's projects a panel shows: its name, opening the list of the others. The
  // one way to switch project in a panel (.cockpit/checks/pieces.mjs), so they all work the same;
  // the place it stands in gives it its size. `count` is a number to show by a project in the list.
  import Menu from "./Menu.svelte";
  import { projectNamed, projects, type Project } from "../../lib/projects.svelte";
  let { value, onpick, count }: { value: Project; onpick: (name: string) => void; count?: (p: Project) => number } = $props();
</script>

<span class="projpick"><Menu floating value={value.name} options={projects.map((p) => p.name)} label="Project" {onpick}
  tip={(n) => projectNamed(n).path} note={count && ((n) => String(count(projectNamed(n)) || ""))} /></span>
