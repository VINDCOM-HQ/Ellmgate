<script lang="ts">
  import type { Component, Snippet } from "svelte"

  let {
    icon,
    title = "",
    message = "No data found.",
    colspan = 0,
    children,
  }: {
    icon?: Component
    title?: string
    message?: string
    colspan?: number
    children?: Snippet
  } = $props()
</script>

{#snippet body()}
  <div class="flex flex-col items-center justify-center gap-3 px-5 py-12 text-center">
    {#if icon}
      {@const Icon = icon}
      <div class="empty-state-icon">
        <Icon class="h-5 w-5" strokeWidth={1.75} aria-hidden="true" />
      </div>
    {/if}
    {#if title}
      <p class="text-sm font-medium text-[var(--ellmgate-text)]">{title}</p>
    {/if}
    <p class="max-w-md text-sm text-[var(--ellmgate-text-secondary)]">{message}</p>
    {#if children}
      <div class="mt-1">{@render children()}</div>
    {/if}
  </div>
{/snippet}

{#if colspan > 0}
  <tr>
    <td {colspan} class="p-0">
      {@render body()}
    </td>
  </tr>
{:else}
  {@render body()}
{/if}
