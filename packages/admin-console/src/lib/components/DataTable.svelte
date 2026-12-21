<script lang="ts">
  import type { Snippet } from "svelte"
  import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from "@lucide/svelte"
  import LoadingSkeleton from "./LoadingSkeleton.svelte"

  let {
    loading = false,
    empty = false,
    emptyMessage = "No data found.",
    columns = 4,
    skeletonRows = 5,
    header,
    children,
    footer,
    totalItems = 0,
    currentPage = $bindable(1),
    pageSize = $bindable(25),
    pageSizeOptions = [10, 25, 50, 100],
  }: {
    loading?: boolean
    empty?: boolean
    emptyMessage?: string
    columns?: number
    skeletonRows?: number
    header: Snippet
    children: Snippet
    footer?: Snippet
    totalItems?: number
    currentPage?: number
    pageSize?: number
    pageSizeOptions?: number[]
  } = $props()

  const showPagination = $derived(totalItems > 0)
  const totalPages = $derived(Math.max(1, Math.ceil(totalItems / pageSize)))
  const startItem = $derived((currentPage - 1) * pageSize + 1)
  const endItem = $derived(Math.min(currentPage * pageSize, totalItems))

  const visiblePages = $derived.by(() => {
    const pages: Array<number | "ellipsis"> = []
    if (totalPages <= 7) {
      for (let i = 1; i <= totalPages; i++) pages.push(i)
    } else {
      pages.push(1)
      if (currentPage > 3) pages.push("ellipsis")
      const start = Math.max(2, currentPage - 1)
      const end = Math.min(totalPages - 1, currentPage + 1)
      for (let i = start; i <= end; i++) pages.push(i)
      if (currentPage < totalPages - 2) pages.push("ellipsis")
      pages.push(totalPages)
    }
    return pages
  })

  function goToPage(page: number) {
    currentPage = Math.max(1, Math.min(totalPages, page))
  }

  function handlePageSizeChange(e: Event) {
    const newSize = Number((e.target as HTMLSelectElement).value)
    pageSize = newSize
    currentPage = 1
  }
</script>

<div class="card overflow-hidden">
  <div class="overflow-x-auto">
    <table class="data-table">
      <thead>
        {@render header()}
      </thead>
      <tbody>
        {#if loading}
          <LoadingSkeleton rows={skeletonRows} {columns} colspan={columns} />
        {:else if empty}
          <tr>
            <td colspan={columns} class="px-5 py-12 text-center text-sm text-[var(--ellmgate-text-secondary)]">
              {emptyMessage}
            </td>
          </tr>
        {:else}
          {@render children()}
        {/if}
      </tbody>
    </table>
  </div>

  {#if showPagination && !loading && !empty}
    <div class="flex items-center justify-between gap-4 px-5 py-3 border-t border-[var(--ellmgate-border)]">
      <div class="flex items-center gap-2 text-sm text-[var(--ellmgate-text-secondary)]">
        <span>Showing {startItem}–{endItem} of {totalItems}</span>
        <select
          value={String(pageSize)}
          onchange={handlePageSizeChange}
          aria-label="Rows per page"
          class="ml-2 text-xs border border-[var(--ellmgate-border)]/50 rounded px-1.5 py-1 bg-[var(--ellmgate-surface)] text-[var(--ellmgate-text)]"
        >
          {#each pageSizeOptions as size}
            <option value={String(size)}>{size} / page</option>
          {/each}
        </select>
      </div>

      <div class="flex items-center gap-1">
        <button
          class="btn-ghost p-1.5 rounded-md disabled:opacity-30 disabled:cursor-not-allowed"
          disabled={currentPage <= 1}
          onclick={() => goToPage(1)}
          aria-label="First page"
        >
          <ChevronsLeft class="h-4 w-4" />
        </button>
        <button
          class="btn-ghost p-1.5 rounded-md disabled:opacity-30 disabled:cursor-not-allowed"
          disabled={currentPage <= 1}
          onclick={() => goToPage(currentPage - 1)}
          aria-label="Previous page"
        >
          <ChevronLeft class="h-4 w-4" />
        </button>

        {#each visiblePages as page}
          {#if page === "ellipsis"}
            <span class="px-1 text-[var(--ellmgate-text-secondary)]">...</span>
          {:else}
            <button
              class="min-w-[32px] h-8 px-2 text-xs font-medium rounded-md transition-colors
                {currentPage === page
                ? 'shadow-sm text-[var(--ellmgate-primary-foreground)] bg-[var(--ellmgate-primary)]'
                : 'btn-ghost text-[var(--ellmgate-text-secondary)]'}"
              onclick={() => goToPage(page)}
            >
              {page}
            </button>
          {/if}
        {/each}

        <button
          class="btn-ghost p-1.5 rounded-md disabled:opacity-30 disabled:cursor-not-allowed"
          disabled={currentPage >= totalPages}
          onclick={() => goToPage(currentPage + 1)}
          aria-label="Next page"
        >
          <ChevronRight class="h-4 w-4" />
        </button>
        <button
          class="btn-ghost p-1.5 rounded-md disabled:opacity-30 disabled:cursor-not-allowed"
          disabled={currentPage >= totalPages}
          onclick={() => goToPage(totalPages)}
          aria-label="Last page"
        >
          <ChevronsRight class="h-4 w-4" />
        </button>
      </div>
    </div>
  {/if}

  {#if footer}
    {@render footer()}
  {/if}
</div>
