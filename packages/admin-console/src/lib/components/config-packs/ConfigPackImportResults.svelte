<script lang="ts">
  import type { ConfigPackApplyResult } from "#lib/config-pack-import.ts"

  let {
    results,
    labelOf,
  }: { results: Readonly<Record<string, ConfigPackApplyResult>>; labelOf: (key: string) => string } = $props()
</script>

<div class="space-y-2">
  {#each Object.entries(results) as [key, result] (key)}
    {@const label = labelOf(key)}
    {@const hasErrors = result.errors.length > 0}
    <div class="rounded-lg border {hasErrors ? 'border-[color-mix(in_srgb,var(--ellmgate-warning)_42%,transparent)] bg-[color-mix(in_srgb,var(--ellmgate-warning)_6%,var(--ellmgate-surface))]' : 'border-[var(--ellmgate-border)]'} px-4 py-3" data-testid="config-pack-result-{key}">
      <div class="flex items-center justify-between">
        <span class="text-sm font-medium text-[var(--ellmgate-text)]">{label}</span>
        <div class="flex items-center gap-3 text-xs text-[var(--ellmgate-text-secondary)]">
          {#if result.created > 0}
            <span class="badge badge-green">{result.created} created</span>
          {/if}
          {#if result.updated > 0}
            <span class="badge badge-blue">{result.updated} updated</span>
          {/if}
          {#if result.skipped > 0}
            <span>{result.skipped} skipped</span>
          {/if}
          {#if hasErrors}
            <span class="badge badge-amber">{result.errors.length} error(s)</span>
          {/if}
        </div>
      </div>
      {#if hasErrors}
        <div class="mt-2 space-y-1">
          {#each result.errors as error, index (index)}
            <p class="text-xs text-[color-mix(in_srgb,var(--ellmgate-warning)_60%,var(--ellmgate-text))]">{error}</p>
          {/each}
        </div>
      {/if}
      {#if result.notes && result.notes.length > 0}
        <div class="mt-2 space-y-1" data-testid="config-pack-result-notes">
          {#each result.notes as note (note)}
            <p class="text-xs text-[var(--ellmgate-text-secondary)]">{note}</p>
          {/each}
        </div>
      {/if}
    </div>
  {/each}
</div>
