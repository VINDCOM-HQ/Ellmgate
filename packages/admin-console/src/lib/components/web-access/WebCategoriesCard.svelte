<script lang="ts">
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { onMount } from "svelte"
  import {
    categoryRows,
    packSummary,
    shortSha256,
    toggleCategory,
    type CategoryPackInfo,
  } from "#lib/components/web-access/web-category-view.ts"
  import type { CategoryId } from "@ellmgate-ai/web-categories"

  let {
    selected,
    onchange,
  }: {
    selected: readonly string[]
    onchange: (next: CategoryId[]) => void
  } = $props()

  let pack = $state<CategoryPackInfo | null>(null)
  let packLoaded = $state(false)
  const rows = $derived(categoryRows(selected))
  const activeCount = $derived(rows.filter((row) => row.selected).length)

  onMount(async () => {
    try {
      const response = await consoleFetch("/api/v1/web-search/categories")
      if (response.ok) {
        const body = await response.json()
        pack = body.data?.pack ?? null
      }
    } catch {
      pack = null
    } finally {
      packLoaded = true
    }
  })
</script>

<div class="card p-6 space-y-4" data-testid="web-categories">
  <div class="flex flex-wrap items-center gap-2">
    <h3 class="text-base font-medium text-[var(--ellmgate-text)]">Blocked categories</h3>
    <span class="badge badge-gray">{activeCount} active</span>
  </div>
  <p class="text-sm text-[var(--ellmgate-text-secondary)]">
    Tick a category to block every site in it. Business services such as sign-in, cloud consoles and code hosts are
    never blocked by a category.
  </p>
  <div class="grid grid-cols-1 gap-3 md:grid-cols-2">
    {#each rows as row (row.id)}
      <label
        class="flex cursor-pointer items-start gap-3 rounded-lg border p-3 transition-all {row.selected
          ? 'border-[var(--ellmgate-error)] bg-[color-mix(in_srgb,var(--ellmgate-error)_6%,transparent)]'
          : 'border-[var(--ellmgate-border)] hover:border-[var(--ring)]'}"
        data-testid="web-category-{row.id}"
      >
        <input
          type="checkbox"
          class="mt-1 h-4 w-4 accent-[var(--primary)]"
          checked={row.selected}
          onchange={() => onchange(toggleCategory(selected, row.id))}
        />
        <span class="space-y-1">
          <span class="flex flex-wrap items-center gap-2">
            <span class="text-sm font-medium text-[var(--ellmgate-text)]">{row.label}</span>
            {#if row.limited}
              <span class="badge badge-amber" title="This category lists only well-known sites">Limited coverage</span>
            {/if}
            {#if row.selected}
              <span class="badge badge-red">Blocked</span>
            {/if}
          </span>
          <span class="block text-xs text-[var(--ellmgate-text-secondary)]">{row.help}</span>
        </span>
      </label>
    {/each}
  </div>
  {#if packLoaded}
    <p class="text-xs text-[var(--ellmgate-text-secondary)]" data-testid="web-category-pack-version">
      {packSummary(pack)}
      {#if pack}
        <span class="font-mono">sha256 {shortSha256(pack.sha256)}</span>
      {/if}
    </p>
  {/if}
</div>
