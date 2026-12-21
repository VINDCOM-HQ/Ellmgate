<script lang="ts">
  import type { Snippet } from "svelte"

  let {
    search,
    filters,
    sort,
    shown,
    total,
    noun,
    activeCount = 0,
    onClear,
  }: {
    search?: Snippet
    filters?: Snippet
    sort?: Snippet
    shown?: number
    total?: number
    noun?: { one: string; many: string }
    activeCount?: number
    onClear?: () => void
  } = $props()

  const countText = $derived.by(() => {
    if (shown === undefined || total === undefined || !noun) return null
    const word = total === 1 ? noun.one : noun.many
    return shown === total ? `${total} ${word}` : `${shown} of ${total} ${word}`
  })
</script>

<div class="filter-bar" role="search">
  {#if search}
    <div class="filter-bar-search">{@render search()}</div>
  {/if}
  {#if filters}
    <div class="filter-bar-filters" role="group" aria-label="Filters">{@render filters()}</div>
  {/if}
  <div class="filter-bar-end">
    {#if activeCount > 0 && onClear}
      <button type="button" class="filter-clear-all" onclick={onClear}>Clear all</button>
    {/if}
    {#if countText}
      <span class="filter-count" role="status">{countText}</span>
    {/if}
    {#if sort}
      {@render sort()}
    {/if}
  </div>
</div>
