<script lang="ts">
  import type { Snippet } from "svelte"
  import { cn } from "#lib/utils.ts"

  let {
    value = $bindable(""),
    tabs,
    children,
  }: {
    value?: string
    tabs: Array<{ id: string; label: string; icon?: Snippet }>
    children: Snippet<[string]>
  } = $props()
</script>

<div>
  <div role="tablist" class="flex border-b border-[var(--ellmgate-border)] mb-6">
    {#each tabs as tab}
      <button
        role="tab"
        aria-selected={value === tab.id}
        aria-controls={`tabpanel-${tab.id}`}
        class={cn(
          "relative flex items-center gap-2 px-4 py-3 text-sm font-medium transition-colors",
          "hover:text-slate-900 dark:hover:text-slate-100",
          value === tab.id
            ? "text-[var(--ellmgate-text)]"
            : "text-[var(--ellmgate-text-secondary)]",
        )}
        onclick={() => (value = tab.id)}
      >
        {#if tab.icon}
          {@render tab.icon()}
        {/if}
        {tab.label}
        {#if value === tab.id}
          <span
            class="absolute bottom-0 left-0 right-0 h-0.5 rounded-full"
            style="background: var(--ellmgate-primary)"
          ></span>
        {/if}
      </button>
    {/each}
  </div>

  <div
    role="tabpanel"
    id={`tabpanel-${value}`}
    aria-labelledby={value}
    class="animate-fade-in"
  >
    {@render children(value)}
  </div>
</div>
