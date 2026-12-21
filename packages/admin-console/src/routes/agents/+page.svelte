<script lang="ts">
  import { onDestroy, onMount, tick } from "svelte"
  import { z } from "zod"
  import { CircleHelp, RefreshCw } from "@lucide/svelte"
  import { page } from "$app/state"
  import { errorMessageOf } from "@vindcom/platform-core/http/error-body"
  import { allPages } from "#lib/console-pages.ts"
  import { consoleFetch, readConsoleData } from "#lib/console-fetch.ts"
  import PageHeader from "#lib/components/PageHeader.svelte"
  import FilterBar from "#lib/components/filters/FilterBar.svelte"
  import FilterMenu from "#lib/components/filters/FilterMenu.svelte"
  import FilterSearch from "#lib/components/filters/FilterSearch.svelte"
  import FilterToggle from "#lib/components/filters/FilterToggle.svelte"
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
    AGENT_UPDATE_FILTER_OPTIONS,
    filterByUpdateStatus,
    parseUpdateFilter,
    summarizeAgentUpdates,
    type AgentUpdateFilter,
  } from "#lib/agent-update-status.ts"
  import {
    CONNECTION_STATUSES,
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
    { value: "status", label: "Status" },
    { value: "last_seen", label: "Last seen" },
    { value: "hostname", label: "Hostname" },
    { value: "user", label: "User" },
    { value: "tokens", label: "Most tokens" },
    { value: "cost", label: "Highest cost" },
    { value: "uptime", label: "Longest uptime" },
    { value: "sessions", label: "Most sessions" },
  ]

  const CONNECTION_OPTIONS: ReadonlyArray<{ value: AgentFleetStatusFilter; label: string }> = [
    { value: "", label: "Any connection" },
    ...CONNECTION_STATUSES.map((status) => ({ value: status, label: connectionStatusView(status).label })),
  ]

  const UPDATE_OPTIONS: ReadonlyArray<{ value: AgentUpdateFilter; label: string }> = [
    { value: "", label: "Any update status" },
    ...AGENT_UPDATE_FILTER_OPTIONS,
  ]

  const TYPE_OPTIONS: ReadonlyArray<{ value: AgentFleetTypeFilter; label: string }> = [
    { value: "", label: "Any client" },
    ...AGENT_FLEET_TYPE_OPTIONS,
  ]

  const USAGE_OPTIONS: ReadonlyArray<{ value: AgentFleetUsageFilter; label: string }> = [
    { value: "", label: "Any usage" },
    { value: "with", label: "Has usage" },
    { value: "without", label: "No usage" },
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
      <h2 id="fleet-agents-heading" class="text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)]">Agents</h2>
      <FilterBar
        shown={loading ? undefined : filteredAgents.length}
        total={loading ? undefined : agents.length}
        noun={{ one: "agent", many: "agents" }}
        activeCount={activeFilterCount}
        onClear={clearFilters}
      >
        {#snippet search()}
          <FilterSearch bind:value={searchQuery} placeholder="Search user, hostname, UPN or integration" label="Search agents" />
        {/snippet}
        {#snippet filters()}
          <FilterMenu label="Connection" bind:value={statusFilter} options={CONNECTION_OPTIONS} defaultValue="" />
          <FilterMenu label="Update" bind:value={updateFilter} options={UPDATE_OPTIONS} defaultValue="" />
          <FilterMenu label="Client" bind:value={typeFilter} options={TYPE_OPTIONS} defaultValue="" />
          <FilterMenu label="Usage" bind:value={usageFilter} options={USAGE_OPTIONS} defaultValue="" />
          <FilterToggle label="UPN mismatch only" bind:pressed={upnMismatchOnly} />
        {/snippet}
        {#snippet sort()}
          <FilterMenu label="Sort" bind:value={sortBy} options={SORT_OPTIONS} defaultValue="status" clearable={false} prefix={false} align="end" />
        {/snippet}
      </FilterBar>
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
