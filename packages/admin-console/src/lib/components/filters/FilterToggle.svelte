<script lang="ts">
  import { Check } from "@lucide/svelte"

  let { label, pressed = $bindable(false) }: { label: string; pressed?: boolean } = $props()
</script>

<button
  type="button"
  class="filter-pill"
  class:filter-pill-active={pressed}
  aria-pressed={pressed}
  onclick={() => (pressed = !pressed)}
>
  {#if pressed}
    <Check class="h-3.5 w-3.5 shrink-0" strokeWidth={2.5} aria-hidden="true" />
  {/if}
  <span>{label}</span>
</button>
