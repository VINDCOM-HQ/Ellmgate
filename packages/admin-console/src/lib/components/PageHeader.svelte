<script lang="ts">
  import type { Snippet } from "svelte"

  let {
    title,
    description = "",
    actions,
  }: {
    title: string
    description?: string
    actions?: Snippet
  } = $props()
</script>

<div class="flex items-start justify-between">
  <div>
    <h1 class="text-2xl font-semibold text-[var(--ellmgate-text)]">{title}</h1>
    {#if description}
      <p class="mt-1 text-sm text-[var(--ellmgate-text-secondary)]">{description}</p>
    {/if}
  </div>
  {#if actions}
    <div class="flex items-center gap-3">
      {@render actions()}
    </div>
  {/if}
</div>
