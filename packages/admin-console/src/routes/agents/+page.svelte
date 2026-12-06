<script lang="ts">
  import { allPages } from "#lib/console-pages.ts"
  import { consoleFetch, readConsoleData } from "#lib/console-fetch.ts"
  import { z } from "zod"
  import { errorMessageOf } from "@vindcom/platform-core/http/error-body"
  import { onMount, onDestroy } from "svelte"
  import Sheet from "#lib/components/Sheet.svelte"
  import { page } from "$app/state"
  import PageHeader from "#lib/components/PageHeader.svelte"
  import SearchInput from "#lib/components/SearchInput.svelte"
  import DataTable from "#lib/components/DataTable.svelte"
  import StatCard from "#lib/components/StatCard.svelte"
  import Badge from "#lib/components/Badge.svelte"
  import ConfirmDialog from "#lib/components/ConfirmDialog.svelte"
  import { addToast } from "#lib/stores/toast.svelte.ts"
  import { Monitor, Wifi, WifiOff, Clock, Zap, DollarSign, CircleHelp, X, Filter, Bot } from "@lucide/svelte"
  import EmptyState from "#lib/components/EmptyState.svelte"
  import { agentHeartbeatStatus } from "#lib/utils/agent-fleet-status.ts"
  import { integrationFleetTypeLabel } from "#lib/utils/session-source-type.ts"
  import {
    AGENT_FLEET_TYPE_OPTIONS,
    agentTypeBadge,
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
  import { agentRegistrationActions, canCleanUpOfflineRegistrations } from "#lib/agent-registration-actions.ts"

  const DeviceRevocation = z.object({ revokedAt: z.string().nullable().optional() })

  interface AgentRegistration {
    id: string
    userId: string
    userEmail: string | null
    userDisplayName: string | null
    hostname: string
    machineUpn: string | null
    agentVersion: string
    engineVersion: string | null
    agentType: string
    sessionCount: number
    uptimeSeconds: number
    upnMismatch: boolean
    lastHeartbeatAt: string | null
    revokedAt: string | null
    createdAt: string
    integrationKeyId: string | null
    integrationLabel: string | null
  }

  let agents: AgentRegistration[] = $state([])
  let fleetUsage = $state<FleetUsage>(EMPTY_FLEET_USAGE)
  let fleetMonthlyTokens = $derived(fleetUsage.totalTokens)
  let fleetMonthlyCost = $derived(fleetUsage.totalCost)
  let loading = $state(true)
  let loadError = $state<string | null>(null)
  let revokeConfirmId: string | null = $state(null)
  let restoreConfirmId: string | null = $state(null)
  let refreshTimer: ReturnType<typeof setInterval> | null = null
  let deleteConfirmId: string | null = $state(null)
  let purgeConfirmOpen = $state(false)
  let purging = $state(false)
  let showHelp = $state(false)
  let searchQuery = $state("")
  let statusFilter = $state<AgentFleetStatusFilter>("")
  let typeFilter = $state<AgentFleetTypeFilter>("")
  let usageFilter = $state<AgentFleetUsageFilter>("")
  let upnMismatchOnly = $state(false)
  let sortBy = $state<AgentFleetSortFilter>("status")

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

  function getStatus(lastHeartbeat: string | null): "online" | "stale" | "offline" {
    return agentHeartbeatStatus(lastHeartbeat)
  }

  const filterContext = $derived({
    statusForAgent: (agent: AgentRegistration) => agentHeartbeatStatus(agent.lastHeartbeatAt),
    usageTokensForAgent: (agent: AgentRegistration) => usageForAgent(fleetUsage, agent).tokens,
    usageCostForAgent: (agent: AgentRegistration) => usageForAgent(fleetUsage, agent).cost,
  })

  const filteredAgents = $derived(
    filterAndSortAgents(
      agents,
      {
        searchQuery,
        statusFilter,
        typeFilter,
        usageFilter,
        upnMismatchOnly,
        sortBy,
      },
      filterContext,
    ),
  )

  const activeFilterCount = $derived(
    countActiveAgentFleetFilters({
      searchQuery,
      statusFilter,
      typeFilter,
      usageFilter,
      upnMismatchOnly,
      sortBy,
    }),
  )

  function clearFilters(): void {
    const defaults = defaultAgentFleetFilterState()
    searchQuery = defaults.searchQuery
    statusFilter = defaults.statusFilter
    typeFilter = defaults.typeFilter
    usageFilter = defaults.usageFilter
    upnMismatchOnly = defaults.upnMismatchOnly
    sortBy = defaults.sortBy
  }

  function formatUptime(seconds: number): string {
    if (seconds < 60) return `${seconds}s`
    if (seconds < 3600) return `${Math.floor(seconds / 60)}m`
    const hours = Math.floor(seconds / 3600)
    const mins = Math.floor((seconds % 3600) / 60)
    if (hours < 24) return `${hours}h ${mins}m`
    const days = Math.floor(hours / 24)
    const remHours = hours % 24
    return `${days}d ${remHours}h`
  }

  function formatTimeAgo(dateStr: string | null): string {
    if (!dateStr) return "Never"
    const diffMs = Date.now() - new Date(dateStr).getTime()
    const diffSec = Math.floor(diffMs / 1000)
    if (diffSec < 60) return `${diffSec}s ago`
    const diffMin = Math.floor(diffSec / 60)
    if (diffMin < 60) return `${diffMin}m ago`
    const diffHr = Math.floor(diffMin / 60)
    if (diffHr < 24) return `${diffHr}h ago`
    return new Date(dateStr).toLocaleDateString()
  }

  function formatTokens(n: number): string {
    if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
    if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`
    return String(n)
  }

  function formatCost(microCents: number): string {
    return `$${(microCents / 100_000_000).toFixed(2)}`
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

  async function handlePurgeOffline(): Promise<void> {
    purging = true
    try {
      const response = await consoleFetch("/api/v1/agent-offline-cleanups", { method: "POST" })
      if (response.ok) {
        const data = await response.json()
        const count = (data as { data?: { deleted?: number } }).data?.deleted ?? 0
        purgeConfirmOpen = false
        addToast(`Cleaned up ${count} offline registration${count !== 1 ? "s" : ""}.`)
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
      const response = await consoleFetch(`/api/v1/agents/${id}`, {
        method: "DELETE",
      })
      if (response.ok) {
        agents = agents.filter((a) => a.id !== id)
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
        const revocation = restore
          ? null
          : await readConsoleData(response, DeviceRevocation, "Revoke failed").catch(() => null)
        const revokedAt = revocation?.revokedAt ?? null
        agents = agents.map((agent) => (agent.id === id ? { ...agent, revokedAt } : agent))
        addToast(restore ? "Device restored. It can use the agent again." : "Device revoked. It is blocked from the agent.")
      } else {
        const err = await response.json().catch(() => ({ error: restore ? "Restore failed" : "Revoke failed" }))
        addToast(errorMessageOf(err, (restore ? "Restore failed" : "Revoke failed")), "error")
      }
    } catch {
      addToast(restore ? "Failed to restore the device." : "Failed to revoke the device.", "error")
    } finally {
      revokeConfirmId = null
      restoreConfirmId = null
    }
  }

  let totalAgents = $derived(agents.length)
  let onlineCount = $derived(agents.filter(a => getStatus(a.lastHeartbeatAt) === "online").length)
  let staleCount = $derived(agents.filter(a => getStatus(a.lastHeartbeatAt) === "stale").length)
  let offlineCount = $derived(
    agents.filter(
      (a) => a.agentType !== "integration" && !a.revokedAt && getStatus(a.lastHeartbeatAt) === "offline",
    ).length,
  )

  const canCleanUpOffline = $derived(canCleanUpOfflineRegistrations(page.data.permissionFlags))

  function refreshAll(): void {
    Promise.all([fetchAgents(), fetchUsage()]).catch(() => {})
  }

  onMount(() => {
    refreshAll()
    refreshTimer = setInterval(refreshAll, 30_000)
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
    description="Connected agent instances and their status. Auto-refreshes every 30 seconds."
  >
    {#snippet actions()}
      <button class="icon-btn order-last" onclick={() => { showHelp = true }} aria-label="Help" title="How to monitor the agent fleet">
        <CircleHelp class="h-4 w-4" />
      </button>
      {#if !loading}
        {#if offlineCount > 0 && canCleanUpOffline}
          <button
            class="btn-ghost-destructive"
            onclick={() => { purgeConfirmOpen = true }}
            disabled={purging}
          >
            Clean up offline ({offlineCount})
          </button>
        {/if}
        <span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[color-mix(in_srgb,var(--ellmgate-surface)_70%,var(--ellmgate-background))] text-[var(--ellmgate-text-secondary)] text-sm">
          <span class="relative flex h-2 w-2">
            {#if onlineCount > 0}
              <span class="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
            {/if}
            <span class="relative inline-flex rounded-full h-2 w-2 {onlineCount > 0 ? 'bg-emerald-500' : 'bg-slate-400'}"></span>
          </span>
          {totalAgents} agent{totalAgents !== 1 ? "s" : ""}
        </span>
      {/if}
    {/snippet}
  </PageHeader>

  <div class="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6">
    <StatCard label="Total" value={String(totalAgents)} glass>
      {#snippet icon()}
        <Monitor class="h-5 w-5 text-slate-500" />
      {/snippet}
    </StatCard>

    <StatCard label="Online" value={String(onlineCount)} glass>
      {#snippet icon()}
        <Wifi class="h-5 w-5 text-emerald-500" />
      {/snippet}
    </StatCard>

    <StatCard label="Stale" value={String(staleCount)} glass>
      {#snippet icon()}
        <Clock class="h-5 w-5 text-amber-500" />
      {/snippet}
    </StatCard>

    <StatCard label="Offline" value={String(offlineCount)} glass>
      {#snippet icon()}
        <WifiOff class="h-5 w-5 text-slate-400" />
      {/snippet}
    </StatCard>

    <StatCard label="Fleet Tokens" value={formatTokens(fleetMonthlyTokens)} glass>
      {#snippet icon()}
        <Zap class="h-5 w-5 text-cyan-500" />
      {/snippet}
    </StatCard>

    <StatCard label="Fleet Cost" value={formatCost(fleetMonthlyCost)} glass>
      {#snippet icon()}
        <DollarSign class="h-5 w-5 text-rose-500" />
      {/snippet}
    </StatCard>
  </div>

  {#if !loading}
    <div class="card p-4 space-y-4">
      <div class="flex flex-wrap items-center gap-3">
        <Filter class="h-4 w-4 text-slate-400 shrink-0" />
        <SearchInput
          bind:value={searchQuery}
          placeholder="Search user, hostname, UPN, or integration label…"
          maxWidth="min-w-[240px] flex-1 max-w-md"
        />
        <select
          value={statusFilter}
          onchange={(e) => {
            statusFilter = e.currentTarget.value as AgentFleetStatusFilter
          }}
          class="select-field text-sm py-1.5 w-auto min-w-[130px]"
          aria-label="Filter by status"
        >
          <option value="">All statuses</option>
          <option value="online">Online</option>
          <option value="stale">Stale</option>
          <option value="offline">Offline</option>
        </select>
        <select
          value={typeFilter}
          onchange={(e) => {
            typeFilter = e.currentTarget.value as AgentFleetTypeFilter
          }}
          class="select-field text-sm py-1.5 w-auto min-w-[140px]"
          aria-label="Filter by agent type"
        >
          <option value="">All types</option>
          {#each AGENT_FLEET_TYPE_OPTIONS as option (option.value)}
            <option value={option.value}>{option.label}</option>
          {/each}
        </select>
        <select
          value={usageFilter}
          onchange={(e) => {
            usageFilter = e.currentTarget.value as AgentFleetUsageFilter
          }}
          class="select-field text-sm py-1.5 w-auto min-w-[150px]"
          aria-label="Filter by monthly usage"
        >
          <option value="">All usage</option>
          <option value="with">Has usage</option>
          <option value="without">No usage</option>
        </select>
        <select
          value={sortBy}
          onchange={(e) => {
            sortBy = e.currentTarget.value as AgentFleetSortFilter
          }}
          class="select-field text-sm py-1.5 w-auto min-w-[150px]"
          aria-label="Sort agents"
        >
          <option value="status">Status</option>
          <option value="last_seen">Last seen</option>
          <option value="hostname">Hostname</option>
          <option value="user">User</option>
          <option value="tokens">Most tokens</option>
          <option value="cost">Highest cost</option>
          <option value="uptime">Longest uptime</option>
          <option value="sessions">Most sessions</option>
        </select>
      </div>
      <div class="flex flex-wrap items-center gap-4">
        <label class="inline-flex items-center gap-2 text-sm text-[var(--ellmgate-text-secondary)] cursor-pointer">
          <input
            type="checkbox"
            class="rounded border-slate-300"
            checked={upnMismatchOnly}
            onchange={(e) => {
              upnMismatchOnly = e.currentTarget.checked
            }}
          />
          UPN mismatch only
        </label>
        {#if activeFilterCount > 0}
          <button type="button" class="btn-ghost" onclick={clearFilters}>
            Clear filters ({activeFilterCount})
          </button>
        {/if}
        {#if agents.length > 0}
          <span class="text-xs text-[var(--ellmgate-text-secondary)] ml-auto">
            {filteredAgents.length} of {agents.length} agent{agents.length === 1 ? "" : "s"}
            {#if activeFilterCount > 0}
              matching filters
            {/if}
          </span>
        {/if}
      </div>
    </div>
  {/if}

  {#if loadError}
    <div class="card p-3 text-sm text-[var(--destructive)]" role="alert">{loadError}</div>
  {/if}

  <DataTable
    {loading}
    empty={agents.length === 0}
    emptyMessage="No agents registered. Agents will appear here after their first heartbeat."
    columns={11}
  >
    {#snippet header()}
      <tr>
        <th class="w-[7%]">Status</th>
        <th class="w-[16%]">User</th>
        <th class="w-[14%]">Hostname</th>
        <th class="w-[7%]">Type</th>
        <th class="w-[7%]">Version</th>
        <th class="w-[6%]">Sessions</th>
        <th class="w-[7%]">Uptime</th>
        <th class="w-[9%]">Tokens</th>
        <th class="w-[8%]">Cost</th>
        <th class="w-[9%]">Last Seen</th>
        <th class="w-[6%]"></th>
      </tr>
    {/snippet}

    {#each filteredAgents as agent (agent.id)}
      {@const status = getStatus(agent.lastHeartbeatAt)}
      <tr>
        <td>
          {#if agent.revokedAt}
            <div class="mb-1">
              <Badge variant="red">Revoked</Badge>
            </div>
          {/if}
          {#if status === "online"}
            <Badge variant="green">
              <span class="inline-flex items-center gap-1.5">
                <span class="relative flex h-2 w-2">
                  <span class="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
                  <span class="relative inline-flex rounded-full h-2 w-2 bg-emerald-500"></span>
                </span>
                Online
              </span>
            </Badge>
          {:else if status === "stale"}
            <Badge variant="amber">
              <span class="inline-flex items-center gap-1.5">
                <span class="h-2 w-2 rounded-full bg-amber-500"></span>
                Stale
              </span>
            </Badge>
          {:else}
            <Badge variant="gray">
              <span class="inline-flex items-center gap-1.5">
                <span class="h-2 w-2 rounded-full bg-slate-300 dark:bg-slate-600"></span>
                Offline
              </span>
            </Badge>
          {/if}
        </td>
        <td>
          <div class="font-medium text-[var(--ellmgate-text)] truncate" title={agent.userDisplayName ?? "Unknown"}>{agent.userDisplayName ?? "Unknown"}</div>
          <div class="text-xs text-[var(--ellmgate-text-secondary)] truncate" title={agent.userEmail ?? ""}>{agent.userEmail}</div>
        </td>
        <td class="min-w-0">
          <div class="font-mono text-sm text-[var(--ellmgate-text)] truncate" title={agent.hostname}>{agent.hostname}</div>
          {#if agent.machineUpn}
            <div class="text-xs text-[var(--ellmgate-text-secondary)] truncate" title={agent.machineUpn}>{agent.machineUpn}</div>
          {/if}
          {#if agent.upnMismatch}
            <div class="mt-0.5">
              <Badge variant="red">UPN Mismatch</Badge>
            </div>
          {/if}
        </td>
        <td>
          {#if agent.agentType === "integration"}
            <Badge variant="cyan">{integrationFleetTypeLabel({ integrationLabel: agent.integrationLabel, hostname: agent.hostname })}</Badge>
          {:else}
            {@const typeBadge = agentTypeBadge(agent.agentType)}
            <Badge variant={typeBadge.variant}>{typeBadge.label}</Badge>
          {/if}
        </td>
        <td class="min-w-0">
          <div class="text-[var(--ellmgate-text-secondary)] text-sm truncate" title={agent.agentVersion}>{agent.agentVersion}</div>
          {#if agent.engineVersion}
            <div class="text-xs text-[var(--ellmgate-text-secondary)] truncate" title={`Engine ${agent.engineVersion}`}>Engine {agent.engineVersion}</div>
          {/if}
        </td>
        <td class="text-[var(--ellmgate-text-secondary)] tabular-nums whitespace-nowrap">{agent.sessionCount}</td>
        <td class="text-[var(--ellmgate-text-secondary)] text-sm whitespace-nowrap">{formatUptime(agent.uptimeSeconds)}</td>
        <td class="text-[var(--ellmgate-text-secondary)] text-sm tabular-nums whitespace-nowrap">{formatTokens(usageForAgent(fleetUsage, agent).tokens)}</td>
        <td class="text-[var(--ellmgate-text-secondary)] text-sm tabular-nums whitespace-nowrap">{formatCost(usageForAgent(fleetUsage, agent).cost)}</td>
        <td class="text-[var(--ellmgate-text-secondary)] text-sm whitespace-nowrap" title={agent.lastHeartbeatAt ? new Date(agent.lastHeartbeatAt).toLocaleString() : "Never"}>
          {formatTimeAgo(agent.lastHeartbeatAt)}
        </td>
        <td class="whitespace-nowrap">
          {#if agent.agentType !== "integration"}
            {@const actions = agentRegistrationActions(agent, status, page.data.permissionFlags)}
            {#if actions.includes("restore")}
              <button
                class="btn-ghost"
                title="Restore this device so it can use the agent again"
                onclick={() => { restoreConfirmId = agent.id }}
              >Restore</button>
            {/if}
            {#if actions.includes("revoke")}
              <button
                class="btn-ghost-destructive"
                title="Block this device from using the agent until an administrator restores it"
                onclick={() => { revokeConfirmId = agent.id }}
              >Revoke</button>
            {/if}
            {#if actions.includes("clean_up")}
              <button
                class="btn-ghost"
                title="Clean up this registration record. The device re-registers on its next heartbeat; it is not blocked."
                onclick={() => { deleteConfirmId = agent.id }}
              >Clean up</button>
            {/if}
          {:else if agent.integrationKeyId}
            <a
              href="/integration-access-keys"
              class="text-xs text-[var(--ellmgate-text-secondary)] hover:text-slate-700 dark:hover:text-slate-200"
              title="Manage integration keys"
            >Keys</a>
          {/if}
        </td>
      </tr>
    {/each}
    {#if !loading && agents.length > 0 && filteredAgents.length === 0}
      <EmptyState icon={Bot} colspan={11} title="No agents match" message="No agents match the current filters. Adjust or clear the filters to see your fleet." />
    {/if}
  </DataTable>

  {#if purgeConfirmOpen}
    <ConfirmDialog
      open={true}
      title="Clean Up Offline Registrations"
      message="Clean up {offlineCount} offline registration record{offlineCount !== 1 ? 's' : ''}, including devices that never sent a heartbeat? This is housekeeping only: the devices are not blocked and re-register on their next heartbeat. Revoked devices are kept. Use Revoke to block a device."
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
</div>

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
    onconfirm={() => {
      if (restoreConfirmId) handleRevocation(restoreConfirmId, true)
    }}
    oncancel={() => { restoreConfirmId = null }}
  />
{/if}

<Sheet bind:open={showHelp} title="Agent Fleet" width="2xl">
  {#snippet content()}
    <div class="px-6 py-5 space-y-6 text-sm text-[var(--ellmgate-text)]">
      <p>Monitor all registered agent instances across your organization. The fleet view auto-refreshes every 30 seconds and shows connectivity, usage, and lifecycle status.</p>
      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Summary Stats</h3>
        <p class="text-[var(--ellmgate-text-secondary)] mb-3">Six stat cards above the table summarize fleet health and current-month usage:</p>
        <ul class="space-y-1.5 list-disc list-inside text-[var(--ellmgate-text-secondary)]">
          <li><strong class="text-[var(--ellmgate-text-secondary)]">Total</strong> — all registered agents.</li>
          <li><strong class="text-[var(--ellmgate-text-secondary)]">Online / Stale / Offline</strong> — counts by heartbeat recency (see thresholds below). Integration agents are excluded from the offline count.</li>
          <li><strong class="text-[var(--ellmgate-text-secondary)]">Fleet Tokens / Fleet Cost</strong> — aggregate usage for the current UTC calendar month.</li>
        </ul>
      </div>
      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Filter Bar</h3>
        <ul class="space-y-1.5 list-disc list-inside text-[var(--ellmgate-text-secondary)]">
          <li><strong class="text-[var(--ellmgate-text-secondary)]">Search</strong> — matches user name, email, hostname, machine UPN, or integration label.</li>
          <li><strong class="text-[var(--ellmgate-text-secondary)]">Status</strong> — online, stale, or offline.</li>
          <li><strong class="text-[var(--ellmgate-text-secondary)]">Type</strong> — Desktop, TUI, VS Code, WebUI, CLI, or Integration.</li>
          <li><strong class="text-[var(--ellmgate-text-secondary)]">Usage</strong> — agents with or without token usage this month.</li>
          <li><strong class="text-[var(--ellmgate-text-secondary)]">Sort</strong> — status, last seen, hostname, user, tokens, cost, uptime, or sessions.</li>
          <li><strong class="text-[var(--ellmgate-text-secondary)]">UPN mismatch only</strong> — show agents where machine UPN does not match the authenticated user.</li>
        </ul>
        <p class="text-xs text-slate-400 mt-2">Use <strong class="text-[var(--ellmgate-text-secondary)]">Clear filters</strong> to reset. The footer shows how many agents match the current filters.</p>
      </div>
      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Status Thresholds</h3>
        <ul class="space-y-1.5 list-disc list-inside text-[var(--ellmgate-text-secondary)]">
          <li><span class="badge badge-green text-[10px]">Online</span> — heartbeat within the last 2 minutes.</li>
          <li><span class="badge badge-amber text-[10px]">Stale</span> — no heartbeat for 2–10 minutes.</li>
          <li><span class="badge badge-gray text-[10px]">Offline</span> — no heartbeat for 10+ minutes.</li>
        </ul>
      </div>
      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Column Reference</h3>
        <div class="rounded-lg border border-[var(--ellmgate-border)] overflow-hidden">
          <table class="w-full text-left text-sm">
            <thead class="bg-[var(--ellmgate-background)]">
              <tr>
                <th class="px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)] w-[100px]">Column</th>
                <th class="px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)]">Description</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-[var(--ellmgate-border)]">
              <tr><td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Status</td><td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Online, stale, or offline badge from last heartbeat.</td></tr>
              <tr><td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">User</td><td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Display name and email of the authenticated user.</td></tr>
              <tr><td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Hostname</td><td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Machine hostname and machine UPN. A <span class="badge badge-red text-[10px]">UPN Mismatch</span> badge appears when machine UPN does not match the signed-in user.</td></tr>
              <tr><td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Type</td><td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Client type badge (Desktop, TUI, VS Code, WebUI, CLI, or Integration label). Each machine registers once per signed-in user, from the agent engine the client runs.</td></tr>
              <tr><td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Version</td><td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Version the interface reports. A second line shows the engine version on that device when the engine reports it.</td></tr>
              <tr><td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Sessions</td><td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Active session count reported by the agent.</td></tr>
              <tr><td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Uptime</td><td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Time since registration on this machine.</td></tr>
              <tr><td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Tokens</td><td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Current-month token usage of the signed-in user (input plus output tokens, across all of that user's devices).</td></tr>
              <tr><td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Cost</td><td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Current-month estimated cost of the signed-in user, across all of that user's devices.</td></tr>
              <tr><td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Last Seen</td><td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Relative time since last heartbeat. Hover for the exact timestamp.</td></tr>
              <tr><td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Actions</td><td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]"><strong>Revoke</strong> blocks a device until an administrator <strong>Restores</strong> it. <strong>Clean up</strong> removes the record of an offline device without blocking it. Integration agents show a <strong>Keys</strong> link to <a href="/integration-access-keys" class="text-blue-600 dark:text-blue-400 hover:underline">Integration Access Keys</a> instead.</td></tr>
            </tbody>
          </table>
        </div>
      </div>
      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Bulk Actions</h3>
        <p class="text-[var(--ellmgate-text-secondary)]"><strong class="text-[var(--ellmgate-text)]">Clean up offline</strong> removes the records of all offline registrations, including devices that never sent a heartbeat, to tidy up entries from reinstalled machines. It is housekeeping, not a block: devices re-register on their next heartbeat. Integrations and revoked devices are kept.</p>
        <p class="text-[var(--ellmgate-text-secondary)] mt-2"><strong class="text-[var(--ellmgate-text)]">Revoke</strong> blocks a device at its next heartbeat. The block survives sign-out and sign-in on the same machine, and the record cannot be cleaned up, until an administrator restores it. Every revoke, restore and clean-up is recorded in the audit trail.</p>
      </div>
    </div>
  {/snippet}
  {#snippet footer()}
    <div class="px-6 py-4 flex justify-end"><button class="btn-primary" onclick={() => { showHelp = false }}>Got it</button></div>
  {/snippet}
</Sheet>

<style>
  @keyframes ping {
    75%, 100% {
      transform: scale(2);
      opacity: 0;
    }
  }
</style>
