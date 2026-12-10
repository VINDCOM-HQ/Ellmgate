<script lang="ts">
  import { onDestroy, onMount, tick } from "svelte"
  import { z } from "zod"
  import { CircleHelp, RefreshCw, X } from "@lucide/svelte"
  import { page } from "$app/state"
  import { errorMessageOf } from "@vindcom/platform-core/http/error-body"
  import { allPages } from "#lib/console-pages.ts"
  import { consoleFetch, readConsoleData } from "#lib/console-fetch.ts"
  import PageHeader from "#lib/components/PageHeader.svelte"
  import SearchInput from "#lib/components/SearchInput.svelte"
  import ConfirmDialog from "#lib/components/ConfirmDialog.svelte"
  import { addToast } from "#lib/stores/toast.svelte.ts"
  import { agentHeartbeatStatus } from "#lib/utils/agent-fleet-status.ts"
  import {
    AGENT_FLEET_TYPE_OPTIONS,
    countActiveAgentFleetFilters,
    defaultAgentFleetFilterState,
    filterAndSortAgents,
    type AgentFleetSortFilter,
    type AgentFleetStatusFilter,
    type AgentFleetTypeFilter,
    type AgentFleetUsageFilter,
  } from "#lib/agent-fleet-filters.ts"
  import { EMPTY_FLEET_USAGE, fleetUsageFromUserRows, usageForAgent, type FleetUsage } from "#lib/agent-fleet-usage.ts"
  import { usageReportOf } from "#lib/utils/usage-metrics.ts"
  import { canCleanUpOfflineRegistrations } from "#lib/agent-registration-actions.ts"
  import {
    agentUpdateStatusView,
    filterByUpdateStatus,
    parseUpdateFilter,
    summarizeAgentUpdates,
    type AgentUpdateFilter,
  } from "#lib/agent-update-status.ts"
  import {
    connectionStatusView,
    countCleanableOffline,
    countConnections,
    pluralize,
    type FleetAgentRow,
  } from "#lib/agent-fleet-view.ts"
  import { readFleetCompatibility, type FleetCompatibility, type FleetNoticeTarget } from "#lib/fleet-compatibility-view.ts"
  import AgentFleetTable from "#lib/components/fleet/AgentFleetTable.svelte"
  import DeploymentSummaryCard from "#lib/components/fleet/DeploymentSummaryCard.svelte"
  import FleetActionsMenu, { type FleetMenuItem } from "#lib/components/fleet/FleetActionsMenu.svelte"
  import FleetHelpSheet from "#lib/components/fleet/FleetHelpSheet.svelte"
  import FleetOverview from "#lib/components/fleet/FleetOverview.svelte"
  import FleetUpdateNotice from "#lib/components/fleet/FleetUpdateNotice.svelte"

  const REFRESH_INTERVAL_MS = 30_000
  const DeviceRevocation = z.object({ revokedAt: z.string().nullable().optional() })

  const SORT_OPTIONS: ReadonlyArray<{ value: AgentFleetSortFilter; label: string }> = [
    { value: "status", label: "Sort: Status" },
    { value: "last_seen", label: "Sort: Last seen" },
    { value: "hostname", label: "Sort: Hostname" },
    { value: "user", label: "Sort: User" },
    { value: "tokens", label: "Sort: Most tokens" },
    { value: "cost", label: "Sort: Highest cost" },
    { value: "uptime", label: "Sort: Longest uptime" },
    { value: "sessions", label: "Sort: Most sessions" },
  ]

  let agents: FleetAgentRow[] = $state([])
  let fleetUsage = $state<FleetUsage>(EMPTY_FLEET_USAGE)
  let compatibility = $state<FleetCompatibility | null>(null)
  let compatibilityFailed = $state(false)
  let nowMs = $state(Date.now())
  let loading = $state(true)
  let refreshing = $state(false)
  let loadError = $state<string | null>(null)
  let revokeConfirmId: string | null = $state(null)
  let restoreConfirmId: string | null = $state(null)
  let deleteConfirmId: string | null = $state(null)
  let purgeConfirmOpen = $state(false)
  let purging = $state(false)
  let showHelp = $state(false)
  let signalsOpen = $state(false)
  let refreshTimer: ReturnType<typeof setInterval> | null = null

  let searchQuery = $state("")
  let statusFilter = $state<AgentFleetStatusFilter>("")
  let typeFilter = $state<AgentFleetTypeFilter>("")
  let usageFilter = $state<AgentFleetUsageFilter>("")
  let upnMismatchOnly = $state(false)
  let updateFilter = $state<AgentUpdateFilter>("")
  let sortBy = $state<AgentFleetSortFilter>("status")

  const statusOf = (agent: FleetAgentRow) => agentHeartbeatStatus(agent.lastHeartbeatAt, nowMs)

  const filterContext = $derived({
    statusForAgent: statusOf,
    usageTokensForAgent: (agent: FleetAgentRow) => usageForAgent(fleetUsage, agent).tokens,
    usageCostForAgent: (agent: FleetAgentRow) => usageForAgent(fleetUsage, agent).cost,
  })

  const filteredAgents = $derived(
    filterByUpdateStatus(
      filterAndSortAgents(agents, { searchQuery, statusFilter, typeFilter, usageFilter, upnMismatchOnly, sortBy }, filterContext),
      updateFilter,
    ),
  )

  const connections = $derived(countConnections(agents, statusOf))
  const cleanableOffline = $derived(countCleanableOffline(agents, statusOf))
  const updateSummary = $derived(summarizeAgentUpdates(agents))
  const canCleanUpOffline = $derived(canCleanUpOfflineRegistrations(page.data.permissionFlags))

  const activeFilterCount = $derived(
    countActiveAgentFleetFilters({ searchQuery, statusFilter, typeFilter, usageFilter, upnMismatchOnly, sortBy }) +
      (updateFilter ? 1 : 0),
  )

  const activeChips = $derived.by(() => {
    const chips: Array<{ key: string; label: string; clear: () => void }> = []
    if (statusFilter) chips.push({ key: "status", label: `Connection: ${connectionStatusView(statusFilter).label}`, clear: () => { statusFilter = "" } })
    if (updateFilter) chips.push({ key: "update", label: `Update: ${agentUpdateStatusView(updateFilter).label}`, clear: () => { updateFilter = "" } })
    if (typeFilter) {
      const type = AGENT_FLEET_TYPE_OPTIONS.find((option) => option.value === typeFilter)?.label ?? typeFilter
      chips.push({ key: "type", label: `Client: ${type}`, clear: () => { typeFilter = "" } })
    }
    if (usageFilter) chips.push({ key: "usage", label: usageFilter === "with" ? "Has usage" : "No usage", clear: () => { usageFilter = "" } })
    if (upnMismatchOnly) chips.push({ key: "upn", label: "UPN mismatch only", clear: () => { upnMismatchOnly = false } })
    if (searchQuery.trim()) chips.push({ key: "search", label: `Search: “${searchQuery.trim()}”`, clear: () => { searchQuery = "" } })
    if (sortBy !== "status") {
      const sort = SORT_OPTIONS.find((option) => option.value === sortBy)?.label ?? sortBy
      chips.push({ key: "sort", label: sort, clear: () => { sortBy = "status" } })
    }
    return chips
  })

  const menuItems = $derived<FleetMenuItem[]>([
    {
      id: "clean-up-offline",
      label: cleanableOffline > 0 ? `Clean up offline registrations (${cleanableOffline})` : "Clean up offline registrations",
      hint: cleanableOffline > 0 ? "Removes the records only. Devices are not blocked." : "No offline registrations to clean up.",
      destructive: true,
      disabled: cleanableOffline === 0 || purging,
      onselect: () => { purgeConfirmOpen = true },
    },
  ])

  function clearFilters(): void {
    const defaults = defaultAgentFleetFilterState()
    searchQuery = defaults.searchQuery
    statusFilter = defaults.statusFilter
    typeFilter = defaults.typeFilter
    usageFilter = defaults.usageFilter
    upnMismatchOnly = defaults.upnMismatchOnly
    sortBy = defaults.sortBy
    updateFilter = ""
  }

  async function fetchAgents(): Promise<void> {
    try {
      const response = await allPages("/api/v1/agents")
      if (response.ok) {
        const data = await response.json()
        agents = data.data ?? []
        loadError = null
      } else {
        loadError = `Could not load agents (${response.status}).`
      }
    } catch {
      loadError = "Could not reach the console to load agents."
    } finally {
      loading = false
    }
  }

  async function fetchUsage(): Promise<void> {
    try {
      const today = new Date().toISOString().slice(0, 10)
      const monthStart = `${today.slice(0, 7)}-01`
      const response = await consoleFetch(`/api/v1/usage?from=${monthStart}&to=${today}&groupBy=user`)
      if (response.ok) {
        const rows = usageReportOf(await response.json()).rows
        fleetUsage = fleetUsageFromUserRows(Array.isArray(rows) ? rows : [])
      }
    } catch {
      fleetUsage = EMPTY_FLEET_USAGE
    }
  }

  async function fetchCompatibility(): Promise<void> {
    try {
      const response = await consoleFetch("/api/v1/fleet-compatibility")
      const next = response.ok ? readFleetCompatibility(await response.json()) : null
      compatibility = next ?? compatibility
      compatibilityFailed = next === null && compatibility === null
    } catch {
      compatibilityFailed = compatibility === null
    }
  }

  async function refreshAll(): Promise<void> {
    refreshing = true
    try {
      await Promise.all([fetchAgents(), fetchUsage(), fetchCompatibility()])
    } finally {
      nowMs = Date.now()
      refreshing = false
    }
  }

  async function handlePurgeOffline(): Promise<void> {
    purging = true
    try {
      const response = await consoleFetch("/api/v1/agent-offline-cleanups", { method: "POST" })
      if (response.ok) {
        const data = await response.json()
        const count = (data as { data?: { deleted?: number } }).data?.deleted ?? 0
        purgeConfirmOpen = false
        addToast(`Cleaned up ${pluralize(count, "offline registration", "offline registrations")}.`)
        await fetchAgents()
      } else {
        const err = await response.json().catch(() => ({ error: "Clean-up failed" }))
        addToast(errorMessageOf(err, "Clean-up failed"), "error")
      }
    } catch {
      addToast("Failed to clean up offline registrations.", "error")
    } finally {
      purging = false
    }
  }

  async function handleDelete(id: string): Promise<void> {
    try {
      const response = await consoleFetch(`/api/v1/agents/${id}`, { method: "DELETE" })
      if (response.ok) {
        agents = agents.filter((agent) => agent.id !== id)
        deleteConfirmId = null
        addToast("Registration cleaned up.")
      } else {
        const err = await response.json().catch(() => ({ error: "Clean-up failed" }))
        addToast(errorMessageOf(err, "Clean-up failed"), "error")
      }
    } catch {
      addToast("Failed to clean up the registration.", "error")
    }
  }

  async function handleRevocation(id: string, restore: boolean): Promise<void> {
    try {
      const response = await consoleFetch(`/api/v1/agents/${id}/revocation`, { method: restore ? "DELETE" : "POST" })
      if (response.ok) {
        const revocation = restore ? null : await readConsoleData(response, DeviceRevocation, "Revoke failed").catch(() => null)
        const revokedAt = revocation?.revokedAt ?? null
        agents = agents.map((agent) => (agent.id === id ? { ...agent, revokedAt } : agent))
        addToast(restore ? "Device restored. It can use the agent again." : "Device revoked. It is blocked from the agent.")
      } else {
        const err = await response.json().catch(() => ({ error: restore ? "Restore failed" : "Revoke failed" }))
        addToast(errorMessageOf(err, restore ? "Restore failed" : "Revoke failed"), "error")
      }
    } catch {
      addToast(restore ? "Failed to restore the device." : "Failed to revoke the device.", "error")
    } finally {
      revokeConfirmId = null
      restoreConfirmId = null
    }
  }

  async function showNoticeTarget(target: FleetNoticeTarget): Promise<void> {
    if (target.kind === "clients") {
      updateFilter = target.filter
      await tick()
      document.getElementById("fleet-agents")?.scrollIntoView({ behavior: "smooth", block: "start" })
      return
    }
    signalsOpen = true
    await tick()
    document.getElementById("deployment-versions")?.scrollIntoView({ behavior: "smooth", block: "start" })
  }

  onMount(() => {
    updateFilter = parseUpdateFilter(page.url.searchParams.get("update"))
    void refreshAll()
    refreshTimer = setInterval(() => void refreshAll(), REFRESH_INTERVAL_MS)
  })

  onDestroy(() => {
    if (refreshTimer) clearInterval(refreshTimer)
  })
</script>

<svelte:head>
  <title>Agents - {page.data.branding?.appName ?? "Admin Console"}</title>
</svelte:head>

<div class="space-y-6">
  <PageHeader
    title="Agent Fleet"
    description="Every device and integration that runs an Ellmgate agent. Refreshes every 30 seconds."
  >
    {#snippet actions()}
      <button
        type="button"
        class="icon-btn"
        onclick={() => void refreshAll()}
        disabled={refreshing}
        aria-label="Refresh now"
        title="Refresh now"
      >
        <RefreshCw class="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
      </button>
      {#if canCleanUpOffline && !loading}
        <FleetActionsMenu label="More fleet actions" items={menuItems} />
      {/if}
      <button type="button" class="icon-btn" onclick={() => { showHelp = true }} aria-label="Help" title="How to read the agent fleet">
        <CircleHelp class="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
      </button>
    {/snippet}
  </PageHeader>

  <FleetUpdateNotice {compatibility} onselect={(target) => void showNoticeTarget(target)} />

  {#if loadError}
    <div class="alert alert-error" role="alert">{loadError}</div>
  {/if}

  <FleetOverview
    {loading}
    {connections}
    {statusFilter}
    onstatus={(next) => { statusFilter = next }}
    updates={updateSummary}
    {updateFilter}
    onupdate={(next) => { updateFilter = next }}
    tokens={fleetUsage.totalTokens}
    cost={fleetUsage.totalCost}
  />

  <DeploymentSummaryCard {compatibility} failed={compatibilityFailed} {nowMs} bind:signalsOpen />

  <section id="fleet-agents" class="card overflow-hidden scroll-mt-6" aria-labelledby="fleet-agents-heading">
    <div class="space-y-3 border-b border-[var(--ellmgate-border)] px-5 py-4">
      <div class="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 id="fleet-agents-heading" class="text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)]">Agents</h2>
        {#if !loading}
          <p class="text-xs text-[var(--ellmgate-text-secondary)]" aria-live="polite" data-testid="fleet-result-count">
            {#if activeFilterCount > 0}
              {filteredAgents.length} of {pluralize(agents.length, "agent", "agents")} match
            {:else}
              {pluralize(agents.length, "agent", "agents")}
            {/if}
          </p>
        {/if}
      </div>

      <div class="fleet-toolbar" role="search" aria-label="Filter agents">
        <SearchInput
          bind:value={searchQuery}
          placeholder="Search user, hostname, UPN or integration…"
          maxWidth="fleet-search"
        />
        <div class="fleet-controls">
          <select
            value={typeFilter}
            onchange={(e) => { typeFilter = e.currentTarget.value as AgentFleetTypeFilter }}
            class="select-field fleet-select"
            aria-label="Filter by client type"
          >
            <option value="">All clients</option>
            {#each AGENT_FLEET_TYPE_OPTIONS as option (option.value)}
              <option value={option.value}>{option.label}</option>
            {/each}
          </select>
          <select
            value={usageFilter}
            onchange={(e) => { usageFilter = e.currentTarget.value as AgentFleetUsageFilter }}
            class="select-field fleet-select"
            aria-label="Filter by monthly usage"
          >
            <option value="">Any usage</option>
            <option value="with">Has usage</option>
            <option value="without">No usage</option>
          </select>
          <select
            value={sortBy}
            onchange={(e) => { sortBy = e.currentTarget.value as AgentFleetSortFilter }}
            class="select-field fleet-select"
            aria-label="Sort agents"
          >
            {#each SORT_OPTIONS as option (option.value)}
              <option value={option.value}>{option.label}</option>
            {/each}
          </select>
          <button
            type="button"
            class="chip-toggle fleet-toggle {upnMismatchOnly ? 'chip-toggle-active' : ''}"
            aria-pressed={upnMismatchOnly}
            title="Show only agents whose machine UPN does not match the signed-in user"
            onclick={() => { upnMismatchOnly = !upnMismatchOnly }}
          >UPN mismatch only</button>
        </div>
      </div>

      {#if activeChips.length > 0}
        <div class="flex flex-wrap items-center gap-2" aria-label="Active filters">
          {#each activeChips as chip (chip.key)}
            <span class="active-filter">
              <span class="truncate">{chip.label}</span>
              <button type="button" class="active-filter-remove" onclick={chip.clear} aria-label={`Remove filter ${chip.label}`}>
                <X class="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
              </button>
            </span>
          {/each}
          <button type="button" class="link-primary text-xs" onclick={clearFilters}>Clear all</button>
        </div>
      {/if}
    </div>

    <AgentFleetTable
      agents={filteredAgents}
      totalCount={agents.length}
      {loading}
      usage={fleetUsage}
      {nowMs}
      permissionFlags={page.data.permissionFlags}
      onclear={clearFilters}
      onrevoke={(id) => { revokeConfirmId = id }}
      onrestore={(id) => { restoreConfirmId = id }}
      oncleanup={(id) => { deleteConfirmId = id }}
    />
  </section>
</div>

{#if purgeConfirmOpen}
  <ConfirmDialog
    open={true}
    title="Clean Up Offline Registrations"
    message="Clean up {pluralize(cleanableOffline, 'offline registration record', 'offline registration records')}, including devices that never sent a heartbeat? This is housekeeping only: the devices are not blocked and re-register on their next heartbeat. Revoked devices are kept. Use Revoke to block a device."
    confirmLabel="Clean up"
    onconfirm={handlePurgeOffline}
    oncancel={() => { purgeConfirmOpen = false }}
  />
{/if}

{#if deleteConfirmId}
  <ConfirmDialog
    open={true}
    title="Clean Up Registration"
    message="Clean up this registration record? This is housekeeping only: the device is not blocked and re-registers on its next heartbeat. Use Revoke to block a device."
    confirmLabel="Clean up"
    onconfirm={() => {
      if (deleteConfirmId) handleDelete(deleteConfirmId)
    }}
    oncancel={() => { deleteConfirmId = null }}
  />
{/if}

{#if revokeConfirmId}
  <ConfirmDialog
    open={true}
    title="Revoke Device"
    message="Revoke this device? Its agent is blocked at its next heartbeat, and it stays blocked even if it signs in again from the same machine, until an administrator restores it."
    confirmLabel="Revoke"
    onconfirm={() => {
      if (revokeConfirmId) handleRevocation(revokeConfirmId, false)
    }}
    oncancel={() => { revokeConfirmId = null }}
  />
{/if}

{#if restoreConfirmId}
  <ConfirmDialog
    open={true}
    title="Restore Device"
    message="Restore this device? Its agent can be used again from its next heartbeat."
    confirmLabel="Restore"
    variant="neutral"
    onconfirm={() => {
      if (restoreConfirmId) handleRevocation(restoreConfirmId, true)
    }}
    oncancel={() => { restoreConfirmId = null }}
  />
{/if}

<FleetHelpSheet bind:open={showHelp} />

<style>
  .fleet-toolbar {
    display: grid;
    gap: 0.75rem;
    grid-template-columns: minmax(0, 1fr);
  }

  .fleet-toolbar :global(.fleet-search) {
    width: 100%;
  }

  .fleet-controls {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem;
  }

  .fleet-select {
    width: auto;
    min-width: 9.5rem;
    padding-top: 0.5rem;
    padding-bottom: 0.5rem;
  }

  .fleet-toggle {
    padding-top: 0.5rem;
    padding-bottom: 0.5rem;
    font-size: 0.875rem;
  }

  .active-filter {
    display: inline-flex;
    max-width: 20rem;
    align-items: center;
    gap: 0.25rem;
    border-radius: 9999px;
    padding: 0.125rem 0.25rem 0.125rem 0.625rem;
    font-size: 0.75rem;
    line-height: 1.25rem;
    color: var(--ellmgate-text);
    background: color-mix(in srgb, var(--ellmgate-primary) 10%, transparent);
    box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--ellmgate-primary) 30%, transparent);
  }

  .active-filter-remove {
    display: inline-flex;
    height: 1.25rem;
    width: 1.25rem;
    align-items: center;
    justify-content: center;
    border-radius: 9999px;
    color: var(--ellmgate-text-secondary);
  }

  .active-filter-remove:hover {
    color: var(--ellmgate-text);
    background: color-mix(in srgb, var(--ellmgate-text) 10%, transparent);
  }

  @media (min-width: 1280px) {
    .fleet-toolbar {
      grid-template-columns: minmax(16rem, 1fr) auto;
      align-items: center;
    }
  }
</style>
