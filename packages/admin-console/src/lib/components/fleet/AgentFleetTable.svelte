<script lang="ts">
  import type { Component } from "svelte"
  import { goto } from "$app/navigation"
  import { Ban, Bot, Code, Eraser, Globe, KeyRound, Monitor, Plug, RotateCcw, SquareTerminal, Terminal } from "@lucide/svelte"
  import Badge from "#lib/components/Badge.svelte"
  import EmptyState from "#lib/components/EmptyState.svelte"
  import LoadingSkeleton from "#lib/components/LoadingSkeleton.svelte"
  import { agentTypeBadge } from "#lib/agent-fleet-filters.ts"
  import { agentRegistrationActions } from "#lib/agent-registration-actions.ts"
  import { agentUpdateStatusView } from "#lib/agent-update-status.ts"
  import { usageForAgent, type FleetUsage } from "#lib/agent-fleet-usage.ts"
  import {
    REVOKED_VIEW,
    connectionStatusView,
    formatCost,
    formatDateTime,
    formatRelativeTime,
    formatTokens,
    formatUptime,
    pluralize,
    type FleetAgentRow,
  } from "#lib/agent-fleet-view.ts"
  import { agentHeartbeatStatus } from "#lib/utils/agent-fleet-status.ts"
  import { integrationFleetTypeLabel } from "#lib/utils/session-source-type.ts"
  import {
    ELEVATED_SHORTCUT_HINT,
    ELEVATED_SHORTCUT_LABEL,
    elevatedShortcutHref,
  } from "#lib/components/elevated-execution/elevated-execution-links.ts"
  import FleetActionsMenu from "./FleetActionsMenu.svelte"
  import FleetStatusBadge from "./FleetStatusBadge.svelte"

  const COLUMNS = 8

  const CLIENT_ICONS: Readonly<Record<string, Component>> = {
    desktop: Monitor,
    tui: SquareTerminal,
    vscode: Code,
    webui: Globe,
    cli: Terminal,
    integration: Plug,
  }

  let {
    agents,
    totalCount,
    loading,
    usage,
    nowMs,
    permissionFlags,
    onclear,
    onrevoke,
    onrestore,
    oncleanup,
  }: {
    agents: readonly FleetAgentRow[]
    totalCount: number
    loading: boolean
    usage: FleetUsage
    nowMs: number
    permissionFlags: Readonly<Record<string, boolean>> | undefined
    onclear: () => void
    onrevoke: (id: string) => void
    onrestore: (id: string) => void
    oncleanup: (id: string) => void
  } = $props()

  function clientLabel(agent: FleetAgentRow): string {
    if (agent.agentType === "integration") {
      return integrationFleetTypeLabel({ integrationLabel: agent.integrationLabel, hostname: agent.hostname })
    }
    return agentTypeBadge(agent.agentType).label
  }
</script>

<div class="overflow-x-auto">
  <table class="data-table fleet-table">
    <thead>
      <tr>
        <th scope="col">Device</th>
        <th scope="col">User</th>
        <th scope="col">Client</th>
        <th scope="col">Connection</th>
        <th scope="col">Update</th>
        <th scope="col">Activity</th>
        <th scope="col" class="text-right">This month</th>
        <th scope="col" class="text-right"><span class="sr-only">Actions</span></th>
      </tr>
    </thead>
    <tbody>
      {#if loading}
        <LoadingSkeleton rows={5} columns={COLUMNS} colspan={COLUMNS} />
      {:else if totalCount === 0}
        <EmptyState
          icon={Bot}
          colspan={COLUMNS}
          title="No agents yet"
          message="Agents appear here after their first heartbeat. Sign in to an Ellmgate client on a managed device to register it."
        />
      {:else if agents.length === 0}
        <EmptyState icon={Bot} colspan={COLUMNS} title="No agents match" message="No agents match the current filters.">
          <button type="button" class="btn-secondary" onclick={onclear}>Clear filters</button>
        </EmptyState>
      {:else}
        {#each agents as agent (agent.id)}
          {@const status = agentHeartbeatStatus(agent.lastHeartbeatAt, nowMs)}
          {@const connection = connectionStatusView(status)}
          {@const agentUsage = usageForAgent(usage, agent)}
          {@const ClientIcon = CLIENT_ICONS[agent.agentType] ?? Bot}
          {@const label = clientLabel(agent)}
          <tr data-update-status={agent.updateStatus ?? "not_rated"}>
            <td>
              <a
                href={`/agents/${agent.id}`}
                class="fleet-host block max-w-[14rem] truncate font-mono text-sm font-medium"
                title={`${agent.hostname}: open device details`}
              >{agent.hostname}</a>
              {#if agent.machineUpn}
                <span class="block max-w-[14rem] truncate text-xs text-[var(--ellmgate-text-secondary)]" title={agent.machineUpn}>{agent.machineUpn}</span>
              {/if}
              {#if agent.upnMismatch}
                <span class="mt-1 inline-flex" title="The machine UPN does not match the signed-in user"><Badge variant="red">UPN mismatch</Badge></span>
              {/if}
            </td>
            <td>
              <span class="block max-w-[13rem] truncate text-[var(--ellmgate-text)]" title={agent.userDisplayName ?? "Unknown"}>{agent.userDisplayName ?? "Unknown"}</span>
              {#if agent.userEmail}
                <span class="block max-w-[13rem] truncate text-xs text-[var(--ellmgate-text-secondary)]" title={agent.userEmail}>{agent.userEmail}</span>
              {/if}
            </td>
            <td>
              <span class="flex max-w-[12rem] min-w-0 items-center gap-1.5 text-[var(--ellmgate-text)]" title={label}>
                <ClientIcon class="h-4 w-4 shrink-0 text-[var(--ellmgate-text-secondary)]" strokeWidth={1.75} aria-hidden="true" />
                <span class="truncate">{label}</span>
              </span>
              <span
                class="mt-0.5 block whitespace-nowrap font-mono text-xs text-[var(--ellmgate-text-secondary)]"
                title={agent.engineVersion ? `App ${agent.agentVersion}, engine ${agent.engineVersion}` : `App ${agent.agentVersion}`}
              >{agent.agentVersion}</span>
              {#if agent.engineVersion && agent.engineVersion !== agent.agentVersion}
                <span class="block whitespace-nowrap font-mono text-xs text-[var(--ellmgate-text-secondary)]">engine {agent.engineVersion}</span>
              {/if}
            </td>
            <td>
              <span class="flex flex-wrap gap-1">
                {#if agent.revokedAt}
                  <FleetStatusBadge label={REVOKED_VIEW.label} tone={REVOKED_VIEW.variant} description={REVOKED_VIEW.description} />
                {/if}
                <FleetStatusBadge label={connection.label} tone={connection.variant} description={connection.description} />
              </span>
              <time
                class="mt-1 block whitespace-nowrap text-xs text-[var(--ellmgate-text-secondary)]"
                datetime={agent.lastHeartbeatAt ?? undefined}
                title={agent.lastHeartbeatAt ? `Last heartbeat ${formatDateTime(agent.lastHeartbeatAt)}` : "No heartbeat yet"}
              >{agent.lastHeartbeatAt ? `Seen ${formatRelativeTime(agent.lastHeartbeatAt, nowMs)}` : "Never seen"}</time>
            </td>
            <td>
              {#if agent.updateStatus}
                {@const updateView = agentUpdateStatusView(agent.updateStatus)}
                <FleetStatusBadge label={updateView.label} tone={updateView.variant} description={updateView.description} />
              {:else}
                <span class="text-xs text-[var(--ellmgate-text-secondary)]" title="Integrations run no engine, so they are not rated">Not rated</span>
              {/if}
            </td>
            <td class="whitespace-nowrap">
              <span class="block tabular-nums text-[var(--ellmgate-text)]">{pluralize(agent.sessionCount, "session", "sessions")}</span>
              <span class="block text-xs text-[var(--ellmgate-text-secondary)]" title="Time since this agent last started">Up {formatUptime(agent.uptimeSeconds)}</span>
            </td>
            <td class="whitespace-nowrap text-right" title="Usage of the signed-in user this month, across all of their devices">
              <span class="block font-mono tabular-nums text-[var(--ellmgate-text)]">{formatTokens(agentUsage.tokens)}<span class="sr-only"> tokens</span></span>
              <span class="block font-mono text-xs tabular-nums text-[var(--ellmgate-text-secondary)]">{formatCost(agentUsage.cost)}</span>
            </td>
            <td>
              <div class="flex items-center justify-end gap-1">
                {#if agent.agentType !== "integration"}
                  {@const actions = agentRegistrationActions(agent, status, permissionFlags)}
                  {@const elevatedHref = elevatedShortcutHref(agent, permissionFlags)}
                  {#if actions.includes("restore")}
                    <button
                      type="button"
                      class="icon-btn"
                      aria-label={`Restore ${agent.hostname}`}
                      title="Restore this device so it can use the agent again"
                      onclick={() => onrestore(agent.id)}
                    ><RotateCcw class="h-4 w-4" strokeWidth={1.75} aria-hidden="true" /></button>
                  {/if}
                  {#if actions.includes("clean_up")}
                    <button
                      type="button"
                      class="icon-btn"
                      aria-label={`Clean up the registration of ${agent.hostname}`}
                      title="Clean up this registration record. The device re-registers on its next heartbeat; it is not blocked."
                      onclick={() => oncleanup(agent.id)}
                    ><Eraser class="h-4 w-4" strokeWidth={1.75} aria-hidden="true" /></button>
                  {/if}
                  {#if actions.includes("revoke")}
                    {#if actions.includes("clean_up")}
                      <span class="mx-0.5 h-5 w-px bg-[var(--ellmgate-border)]" aria-hidden="true"></span>
                    {/if}
                    <button
                      type="button"
                      class="icon-btn icon-btn-destructive"
                      aria-label={`Revoke ${agent.hostname}`}
                      title="Block this device from using the agent until an administrator restores it"
                      onclick={() => onrevoke(agent.id)}
                    ><Ban class="h-4 w-4" strokeWidth={1.75} aria-hidden="true" /></button>
                  {/if}
                  {#if elevatedHref}
                    <FleetActionsMenu
                      label={`More actions for ${agent.hostname}`}
                      items={[
                        {
                          id: "elevated-execution",
                          label: ELEVATED_SHORTCUT_LABEL,
                          hint: ELEVATED_SHORTCUT_HINT,
                          onselect: () => void goto(elevatedHref),
                        },
                      ]}
                    />
                  {/if}
                {:else if agent.integrationKeyId}
                  <a
                    href="/integration-access-keys"
                    class="icon-btn"
                    aria-label={`Manage the integration key for ${label}`}
                    title="Manage integration keys"
                  ><KeyRound class="h-4 w-4" strokeWidth={1.75} aria-hidden="true" /></a>
                {/if}
              </div>
            </td>
          </tr>
        {/each}
      {/if}
    </tbody>
  </table>
</div>

<style>
  .fleet-table {
    min-width: 60rem;
  }

  .fleet-table :global(th),
  .fleet-table :global(td) {
    padding-left: 0.875rem;
    padding-right: 0.875rem;
    vertical-align: top;
  }

  .fleet-table :global(th:first-child),
  .fleet-table :global(td:first-child) {
    padding-left: 1.25rem;
  }

  .fleet-table :global(th:last-child),
  .fleet-table :global(td:last-child) {
    padding-right: 1.25rem;
  }

  .fleet-table :global(td) {
    padding-top: 0.875rem;
    padding-bottom: 0.875rem;
  }

  .fleet-table :global(td[colspan]) {
    padding: 0;
  }

  .fleet-table :global(th) {
    white-space: nowrap;
  }

  .fleet-table :global(th:first-child),
  .fleet-table :global(tbody tr > td:first-child:not([colspan])) {
    position: sticky;
    left: 0;
    z-index: 1;
    background: var(--ellmgate-surface);
  }

  .fleet-table :global(tbody tr:nth-child(even) > td:first-child:not([colspan])) {
    background: color-mix(in srgb, var(--ellmgate-surface) 40%, var(--ellmgate-background));
  }

  .fleet-host {
    color: var(--ellmgate-text);
    border-radius: 0.25rem;
  }

  .fleet-host:hover {
    color: var(--ellmgate-primary);
    text-decoration: underline;
    text-underline-offset: 3px;
  }

  tr[data-update-status="update_required"] td:first-child {
    box-shadow: inset 3px 0 0 var(--ellmgate-error);
  }

  tr[data-update-status="console_update_required"] td:first-child {
    box-shadow: inset 3px 0 0 var(--ellmgate-warning);
  }
</style>
