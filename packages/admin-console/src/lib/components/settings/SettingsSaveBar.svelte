<script lang="ts">
  let {
    note,
    problem = null,
    label,
    dirty = false,
    saving = false,
    disabled = false,
    testId,
    onsave,
  }: {
    note: string
    problem?: string | null
    label: string
    dirty?: boolean
    saving?: boolean
    disabled?: boolean
    testId?: string
    onsave: () => void
  } = $props()
</script>

<div class="save-bar">
  <div class="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
    {#if problem}
      <p class="text-sm text-[var(--ellmgate-error)]" role="status">{problem}</p>
    {:else}
      <p class="text-sm text-[var(--ellmgate-text-secondary)]">{note}</p>
    {/if}
    {#if dirty}<span role="status" class="badge badge-amber">Unsaved changes</span>{/if}
  </div>
  <button class="btn-primary shrink-0" onclick={onsave} disabled={disabled || saving} data-testid={testId}>
    {saving ? "Saving..." : label}
  </button>
</div>

<style>
  .save-bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 0.75rem 1rem;
    padding: 0.875rem 1.25rem;
    border-top: 1px solid var(--border);
    background: color-mix(in srgb, var(--ellmgate-text) 2.5%, var(--card));
    border-bottom-left-radius: inherit;
    border-bottom-right-radius: inherit;
  }
</style>
