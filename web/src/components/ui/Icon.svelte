<script lang="ts">
  // One icon of the app's set (lib/icons.ts, Lucide). The only way the page draws an icon
  // (.cockpit/checks/icons.mjs): same set, same line weight at any size. `fill` fills the shape
  // (a stop square); `weight` is the line's width in CSS pixels, for the one icon that must stand out
  // (send). Its color is the text's (currentColor).
  import { ICONS, iconStyle, type IconName } from "../../lib/icons";
  let { name, size = 16, fill = false, weight, class: cls = "" }: { name: IconName; size?: number; fill?: boolean; weight?: number; class?: string } = $props();
</script>

<svg class="icon {cls}" viewBox="0 0 24 24" width={size} height={size} style={iconStyle(size, fill, weight)} aria-hidden="true">{@html ICONS[name]}</svg>
