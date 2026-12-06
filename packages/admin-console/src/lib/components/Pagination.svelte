<script lang="ts">
  import { page } from "$app/state"
  import { buildPaginationView, paginationHref } from "#lib/pagination.ts"

  let {
    limit,
    offset,
    returned,
    total = null,
    label = "results",
  }: {
    limit: number
    offset: number
    returned: number
    total?: number | null
    label?: string
  } = $props()

  const view = $derived(buildPaginationView({ limit, offset, returned, total }))
  const pathname = $derived(page.url.pathname)
  const search = $derived(page.url.search)
</script>

{#if view.hasPrev || view.hasNext || returned > 0}
  <nav class="pagination" aria-label="Pagination">
    <span class="pagination-range" aria-live="polite">{view.rangeLabel}</span>
    <div class="pagination-controls">
      {#if view.hasPrev}
        <a class="btn-secondary text-sm" href={paginationHref(pathname, search, view.prevOffset, limit)}>
          Previous
          <span class="sr-only">page of {label}</span>
        </a>
      {:else}
        <span class="btn-secondary text-sm pagination-disabled" aria-disabled="true">Previous</span>
      {/if}
      {#if view.hasNext}
        <a class="btn-secondary text-sm" href={paginationHref(pathname, search, view.nextOffset, limit)}>
          Next
          <span class="sr-only">page of {label}</span>
        </a>
      {:else}
        <span class="btn-secondary text-sm pagination-disabled" aria-disabled="true">Next</span>
      {/if}
    </div>
  </nav>
{/if}

<style>
  .pagination {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 0.75rem;
    padding-top: 1rem;
    border-top: 1px solid var(--border);
  }

  .pagination-range {
    font-size: 0.875rem;
    color: var(--muted-foreground);
    font-variant-numeric: tabular-nums;
  }

  .pagination-controls {
    display: flex;
    gap: 0.5rem;
  }

  .pagination-disabled {
    opacity: 0.5;
    cursor: not-allowed;
    pointer-events: none;
  }

  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    margin: -1px;
    overflow: hidden;
    clip: rect(0, 0, 0, 0);
    white-space: nowrap;
    border-width: 0;
  }
</style>
