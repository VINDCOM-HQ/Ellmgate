<script lang="ts">
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { onMount } from "svelte"
  import { Activity, RefreshCw } from "@lucide/svelte"
  import EmptyState from "#lib/components/EmptyState.svelte"
  import FilterBar from "#lib/components/filters/FilterBar.svelte"
  import FilterMenu from "#lib/components/filters/FilterMenu.svelte"
  import { buildPaginationView } from "#lib/pagination.ts"
  import {
    ACTIVITY_KIND_OPTIONS,
    ACTIVITY_OUTCOME_OPTIONS,
    activityFilterString,
    activityQueryString,
    detailLabel,
    formatCounts,
    formatTotal,
    hostLabel,
    kindLabel,
    outcomeBadge,
    outcomeLabel,
    type WebAccessEventDetail,
  } from "./web-access-display"

  interface ActivityEvent {
    id: string
    occurredAt: string
    userSubject: string
    kind: string
    outcome: string
    host: string | null
    query: string | null
    category: string | null
    resultCount: number | null
    withheldCount: number | null
    detail: WebAccessEventDetail["detail"]
    categoryId: string | null
    clientReported: boolean
  }

  const PAGE_SIZE = 25
  const KIND_OPTIONS = ACTIVITY_KIND_OPTIONS.map((option) =>
    option.value === "" ? { value: "", label: "Any kind" } : { value: option.value, label: option.label },
  )
  const OUTCOME_OPTIONS = ACTIVITY_OUTCOME_OPTIONS.map((option) =>
    option.value === "" ? { value: "", label: "Any outcome" } : { value: option.value, label: option.label },
  )

  let kind = $state("")
  let outcome = $state("")
  let currentPage = $state(1)
  let pageCursors: Array<string | null> = $state([null])
  let events: ActivityEvent[] = $state([])
  let total = $state(0)
  let totalCapped = $state(false)
  let loading = $state(true)
  let failed = $state(false)
  let latestRequest = 0
  let inFlight: AbortController | null = null

  const view = $derived(
    buildPaginationView({
      limit: PAGE_SIZE,
      offset: (currentPage - 1) * PAGE_SIZE,
      returned: events.length,
      total: totalCapped ? null : total,
    }),
  )

  const activeFilterCount = $derived((kind ? 1 : 0) + (outcome ? 1 : 0))

  const hasNextPage = $derived(typeof pageCursors[currentPage] === "string")

  const rangeLabel = $derived(
    totalCapped && events.length > 0 ? `${view.rangeLabel} of ${formatTotal(total, true)}` : view.rangeLabel,
  )

  async function load() {
    const requestId = ++latestRequest
    inFlight?.abort()
    const controller = new AbortController()
    inFlight = controller
    loading = true
    failed = false
    try {
      const cursor = pageCursors[currentPage - 1] ?? null
      const query = activityQueryString({ kind, outcome, cursor, limit: PAGE_SIZE })
      const filter = activityFilterString({ kind, outcome })
      const [response, countResponse] = await Promise.all([
        consoleFetch(`/api/v1/web-search/activity?${query}`, { signal: controller.signal }),
        consoleFetch(`/api/v1/web-search/activity-count${filter ? `?${filter}` : ""}`, { signal: controller.signal }),
      ])
      if (requestId !== latestRequest) return
      if (!response.ok || !countResponse.ok) {
        failed = true
        return
      }
      const [body, counted] = await Promise.all([response.json(), countResponse.json()])
      if (requestId !== latestRequest) return
      events = body.data
      pageCursors = [...pageCursors.slice(0, currentPage), body.nextCursor ?? null]
      total = counted.data.total
      totalCapped = counted.data.totalCapped === true
    } catch {
      if (requestId !== latestRequest) return
      failed = true
    } finally {
      if (requestId === latestRequest) {
        loading = false
        inFlight = null
      }
    }
  }

  function applyFilters() {
    currentPage = 1
    pageCursors = [null]
    void load()
  }

  function setKind(value: string) {
    kind = value
    applyFilters()
  }

  function setOutcome(value: string) {
    outcome = value
    applyFilters()
  }

  function clearFilters() {
    kind = ""
    outcome = ""
    applyFilters()
  }

  function goTo(pageNumber: number) {
    currentPage = pageNumber
    void load()
  }

  function formatTime(iso: string): string {
    return new Date(iso).toLocaleString()
  }

  onMount(() => {
    void load()
  })
</script>

<div class="card p-6 space-y-4">
  <div class="flex flex-wrap items-start justify-between gap-4">
    <div>
      <h2 class="text-lg font-medium text-[var(--ellmgate-text)]">Activity</h2>
      <p class="text-sm text-[var(--ellmgate-text-secondary)] mt-0.5">
        Web searches, page fetches, shell commands that reach the internet and MCP tool calls, as the gateway and
        agents report them. Only the hostname is recorded, never the full address. Entries are kept for 90 days.
      </p>
    </div>
  </div>

  <FilterBar activeCount={activeFilterCount} onClear={clearFilters}>
    {#snippet filters()}
      <FilterMenu label="Kind" bind:value={() => kind, setKind} options={KIND_OPTIONS} defaultValue="" />
      <FilterMenu label="Outcome" bind:value={() => outcome, setOutcome} options={OUTCOME_OPTIONS} defaultValue="" />
    {/snippet}
    {#snippet sort()}
      <button class="icon-btn" onclick={() => load()} aria-label="Refresh activity" title="Refresh activity">
        <RefreshCw class="h-4 w-4" strokeWidth={1.75} />
      </button>
    {/snippet}
  </FilterBar>

  {#if failed}
    <div class="alert-error rounded-lg border px-4 py-3 text-sm">
      The activity log could not be loaded. Refresh to try again.
    </div>
  {:else}
    <div class="overflow-x-auto rounded-lg border border-[var(--ellmgate-border)]">
      <table class="data-table">
        <thead>
          <tr>
            <th>Time</th>
            <th>User</th>
            <th>Kind</th>
            <th>Outcome</th>
            <th>Host</th>
            <th>Search terms</th>
            <th>Results</th>
          </tr>
        </thead>
        <tbody>
          {#if loading && events.length === 0}
            <tr>
              <td colspan="7" class="text-center text-sm text-[var(--ellmgate-text-secondary)]">Loading activity…</td>
            </tr>
          {:else if events.length === 0}
            <EmptyState
              icon={Activity}
              colspan={7}
              title="No activity yet"
              message="Web access events appear here once agents search or fetch through the gateway."
            />
          {:else}
            {#each events as event (event.id)}
              <tr>
                <td class="whitespace-nowrap font-mono text-xs tabular-nums text-[var(--ellmgate-text-secondary)]">
                  {formatTime(event.occurredAt)}
                </td>
                <td class="max-w-[180px] truncate font-mono text-xs text-[var(--ellmgate-text)]" title={event.userSubject}>
                  {event.userSubject}
                </td>
                <td class="whitespace-nowrap text-[var(--ellmgate-text)]">{kindLabel(event.kind)}</td>
                <td class="whitespace-nowrap">
                  <span class="badge {outcomeBadge(event.outcome)}" title={detailLabel(event) || undefined}>
                    {outcomeLabel(event.outcome)}
                  </span>
                  {#if detailLabel(event)}
                    <div class="mt-1 text-xs text-[var(--ellmgate-text-secondary)]">{detailLabel(event)}</div>
                  {/if}
                </td>
                {#if event.host}
                  <td class="max-w-[220px] truncate font-mono text-xs text-[var(--ellmgate-text)]" title={event.host}>
                    {event.host}
                  </td>
                {:else}
                  <td class="whitespace-nowrap text-xs italic text-[var(--ellmgate-text-secondary)]">
                    {hostLabel(event.host, event.kind)}
                  </td>
                {/if}
                <td class="max-w-[260px] truncate text-[var(--ellmgate-text-secondary)]" title={event.query ?? undefined}>
                  {event.query ?? ""}
                </td>
                <td class="whitespace-nowrap tabular-nums text-[var(--ellmgate-text-secondary)]">
                  {formatCounts(event.resultCount, event.withheldCount, event.outcome)}
                </td>
              </tr>
            {/each}
          {/if}
        </tbody>
      </table>
    </div>

    {#if total > 0}
      <nav class="flex flex-wrap items-center justify-between gap-3" aria-label="Activity pages">
        <span class="text-sm tabular-nums text-[var(--ellmgate-text-secondary)]" aria-live="polite">{rangeLabel}</span>
        <div class="flex gap-2">
          <button class="btn-secondary" disabled={!view.hasPrev || loading} onclick={() => goTo(currentPage - 1)}>
            Previous
          </button>
          <button class="btn-secondary" disabled={!hasNextPage || loading} onclick={() => goTo(currentPage + 1)}>
            Next
          </button>
        </div>
      </nav>
    {/if}
  {/if}
</div>
