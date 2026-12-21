<script lang="ts">
  import { X } from "@lucide/svelte"

  let { label, options, selected, onchange }: {
    label: string
    options: readonly { id: string; label: string; detail?: string }[]
    selected: readonly string[]
    onchange: (ids: string[]) => void
  } = $props()

  let query = $state("")
  const matches = $derived(options.filter((option) => !selected.includes(option.id) && `${option.label} ${option.detail ?? ""}`.toLowerCase().includes(query.trim().toLowerCase())))
  const shown = $derived(matches.slice(0, 6))
</script>

<div class="min-w-0 space-y-2">
  {#if selected.length > 0}
    <ul class="flex flex-wrap gap-2" aria-label={`Selected ${label.toLowerCase()}`}>
      {#each selected as id (id)}
        {@const option = options.find((candidate) => candidate.id === id)}
        <li class="inline-flex max-w-full items-center gap-2 rounded-lg border border-[var(--ellmgate-border)] px-3 py-1 text-sm">
          <span class="min-w-0 break-words">{option?.label ?? `${id.slice(0, 8)} (unavailable)`}</span>
          <button type="button" class="btn-ghost shrink-0 p-1" aria-label={`Remove ${option?.label ?? id}`} onclick={() => onchange(selected.filter((value) => value !== id))}>
            <X class="h-4 w-4" />
          </button>
        </li>
      {/each}
    </ul>
  {/if}
  <details class="rounded-lg border border-[var(--ellmgate-border)]">
    <summary class="cursor-pointer px-3 py-2 text-sm font-medium">Choose {label.toLowerCase()} <span class="font-normal text-[var(--ellmgate-text-secondary)]">· {selected.length} selected</span></summary>
    <div class="space-y-2 border-t border-[var(--ellmgate-border)] p-3">
      <input type="search" class="input-field" aria-label={`Search ${label.toLowerCase()}`} placeholder={`Search ${label.toLowerCase()}`} bind:value={query} />
      {#each shown as option (option.id)}
        <button type="button" class="flex w-full min-w-0 items-center justify-between gap-3 rounded-md px-2 py-2 text-left hover:bg-[color-mix(in_srgb,var(--ellmgate-primary)_6%,transparent)]" onclick={() => onchange([...selected, option.id])}>
          <span class="min-w-0">
            <span class="block break-words text-sm">{option.label}</span>
            {#if option.detail}<span class="block break-words text-xs text-[var(--ellmgate-text-secondary)]">{option.detail}</span>{/if}
          </span>
          <span class="shrink-0 text-xs text-[var(--ellmgate-primary)]">Add</span>
        </button>
      {:else}
        <p class="text-sm text-[var(--ellmgate-text-secondary)]">{query ? "No matches. Try another search." : "No more options available."}</p>
      {/each}
      {#if matches.length > shown.length}
        <p class="text-xs text-[var(--ellmgate-text-secondary)]">{matches.length - shown.length} more. Search to narrow the list.</p>
      {/if}
    </div>
  </details>
</div>
