<script lang="ts">
  import type { AgentFleetStatusFilter } from "#lib/agent-fleet-filters.ts"
  import {
    AGENT_UPDATE_FILTER_OPTIONS,
    agentUpdateStatusView,
    updatesNeedingAttention,
    type AgentUpdateFilter,
    type AgentUpdateSummary,
  } from "#lib/agent-update-status.ts"
  import {
    CONNECTION_STATUSES,
    connectionStatusView,
    formatCost,
    formatTokens,
    type FleetConnectionCounts,
  } from "#lib/agent-fleet-view.ts"
  import FleetFilterChip from "./FleetFilterChip.svelte"

  let {
    loading,
    connections,
    statusFilter,
    onstatus,
    updates,
    updateFilter,
    onupdate,
    tokens,
    cost,
  }: {
    loading: boolean
    connections: FleetConnectionCounts
    statusFilter: AgentFleetStatusFilter
    onstatus: (next: AgentFleetStatusFilter) => void
    updates: AgentUpdateSummary
    updateFilter: AgentUpdateFilter
    onupdate: (next: AgentUpdateFilter) => void
    tokens: number
    cost: number
  } = $props()

  const attention = $derived(updatesNeedingAttention(updates))

  const updateHeadline = $derived.by(() => {
    if (attention > 0) return { value: String(attention), unit: attention === 1 ? "client needs attention" : "clients need attention" }
    if (updates.up_to_date > 0) return { value: String(updates.up_to_date), unit: "up to date" }
    return { value: "0", unit: "clients reported a version" }
  })
</script>

<div class="grid gap-4 md:grid-cols-2 md:grid-flow-row-dense xl:grid-cols-[minmax(0,1fr)_minmax(0,1.55fr)_minmax(0,0.85fr)]" data-testid="fleet-overview">
  <section class="card overview-card" aria-labelledby="fleet-connection-heading">
    <h2 id="fleet-connection-heading" class="overview-label">Connection</h2>
    <p class="overview-figure">
      {#if loading}<span class="skeleton inline-block h-7 w-10 align-middle"></span>{:else}<span class="tabular-nums">{connections.total}</span>{/if}
      <span class="overview-unit">{connections.total === 1 ? "agent registered" : "agents registered"}</span>
    </p>
    <div class="flex flex-wrap gap-2" role="group" aria-label="Show agents by connection">
      {#each CONNECTION_STATUSES as status (status)}
        {@const view = connectionStatusView(status)}
        <FleetFilterChip
          label={view.label}
          count={connections[status]}
          tone={view.variant}
          pressed={statusFilter === status}
          description={view.description}
          testid={`connection-${status}`}
          onclick={() => onstatus(statusFilter === status ? "" : status)}
        />
      {/each}
    </div>
  </section>

  <section class="card overview-card md:col-span-2 xl:col-span-1" aria-labelledby="fleet-updates-heading" data-testid="client-updates">
    <h2 id="fleet-updates-heading" class="overview-label">Client updates</h2>
    <p class="overview-figure">
      {#if loading}<span class="skeleton inline-block h-7 w-10 align-middle"></span>{:else}<span class="tabular-nums">{updateHeadline.value}</span>{/if}
      <span class="overview-unit">{updateHeadline.unit}</span>
    </p>
    <div class="flex flex-wrap gap-2" role="group" aria-label="Show clients by update status">
      {#each AGENT_UPDATE_FILTER_OPTIONS as option (option.value)}
        {@const view = agentUpdateStatusView(option.value)}
        <FleetFilterChip
          label={view.label}
          count={updates[option.value]}
          tone={view.variant}
          pressed={updateFilter === option.value}
          description={view.description}
          testid={`client-updates-${option.value}`}
          onclick={() => onupdate(updateFilter === option.value ? "" : option.value)}
        />
      {/each}
    </div>
  </section>

  <section class="card overview-card" aria-labelledby="fleet-usage-heading">
    <h2 id="fleet-usage-heading" class="overview-label">Usage this month</h2>
    <dl class="grid grid-cols-2 gap-4">
      <div>
        <dt class="text-xs text-[var(--ellmgate-text-secondary)]">Tokens</dt>
        <dd class="overview-figure mt-1">{formatTokens(tokens)}</dd>
      </div>
      <div>
        <dt class="text-xs text-[var(--ellmgate-text-secondary)]">Estimated cost</dt>
        <dd class="overview-figure mt-1">{formatCost(cost)}</dd>
      </div>
    </dl>
    <p class="text-xs text-[var(--ellmgate-text-secondary)]">Signed-in users on these agents, since the 1st (UTC).</p>
  </section>
</div>

<style>
  .overview-card {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
    padding: 1.25rem;
  }

  .overview-label {
    font-size: 0.75rem;
    line-height: 1rem;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--ellmgate-text-secondary);
  }

  .overview-figure {
    display: flex;
    align-items: baseline;
    gap: 0.5rem;
    font-family: var(--ellmgate-font-display);
    font-size: 1.625rem;
    line-height: 2rem;
    font-weight: 600;
    color: var(--ellmgate-text);
    font-variant-numeric: tabular-nums;
  }

  .overview-unit {
    font-family: var(--ellmgate-font-sans);
    font-size: 0.875rem;
    line-height: 1.25rem;
    font-weight: 400;
    color: var(--ellmgate-text-secondary);
  }
</style>
