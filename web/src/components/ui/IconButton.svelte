<script lang="ts">
  // A square button showing one icon of the app's set: for actions you repeat (new, close, more).
  // The label is required: it's the tooltip and what screen readers say.
  import Icon from "./Icon.svelte";
  import type { IconName } from "../../lib/icons";
  let { label, icon, onclick, on = false }: { label: string; icon: IconName; onclick: (e: MouseEvent) => void; on?: boolean } = $props();
</script>

<button type="button" class="ibtn" class:on title={label} aria-label={label} {onclick}>
  <Icon name={icon} />
</button>
