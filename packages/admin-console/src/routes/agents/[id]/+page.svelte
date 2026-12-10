<script lang="ts">
  import { onMount, type Component } from "svelte"
  import { page } from "$app/state"
  import { ArrowLeft, Bot, Code, Globe, Monitor, Plug, ShieldCheck, SquareTerminal, Terminal, TriangleAlert } from "@lucide/svelte"
  import Badge from "#lib/components/Badge.svelte"
  import FleetStatusBadge from "#lib/components/fleet/FleetStatusBadge.svelte"
  import { agentTypeBadge } from "#lib/agent-fleet-filters.ts"
  import { agentUpdateStatusView, configStatusLabel, signalReasonLabel } from "#lib/agent-update-status.ts"
  import {
    REVOKED_VIEW,
    connectionStatusView,
    formatDateTime,
    formatRelativeTime,
    formatUptime,
    pluralize,
  } from "#lib/agent-fleet-view.ts"
  import { agentDetailCallout } from "#lib/agent-detail-view.ts"
  import {
    ELEVATED_SHORTCUT_HINT,
    ELEVATED_SHORTCUT_LABEL,
    elevatedShortcutHref,
  } from "#lib/components/elevated-execution/elevated-execution-links.ts"
  import type { PageData } from "./$types"

  let { data }: { data: PageData } = $props()

  const CLIENT_ICONS: Readonly<Record<string, Component>> = {
    desktop: Monitor,
    tui: SquareTerminal,
    vscode: Code,
    webui: Globe,
    cli: Terminal,
    integration: Plug,
  }

  const agent = $derived(data.agent)
  const updateView = $derived(agent.updateStatus === null ? null : agentUpdateStatusView(agent.updateStatus))
  const connection = $derived(connectionStatusView(agent.heartbeatStatus))
  const refusal = $derived(configStatusLabel(agent.configStatus))
  const callout = $derived(agentDetailCallout(agent))
  const clientLabel = $derived(agentTypeBadge(agent.agentType).label)
  const ClientIcon = $derived(CLIENT_ICONS[agent.agentType] ?? Bot)
  const elevatedHref = $derived(elevatedShortcutHref(agent, page.data.permissionFlags))

  let nowMs = $state<number | null>(null)

  onMount(() => {
    nowMs = Date.now()
  })
</script>

<svelte:head>
  <title>{agent.hostname} - Agents - {data.branding?.appName ?? "Admin Console"}</title>
</svelte:head>

{#snippet when(value: string | null)}
  {#if nowMs === null}
    <span class="skeleton inline-block h-4 w-40 align-middle"></span>
  {:else if value}
    <time datetime={value}>{formatDateTime(value)}</time>
    <span class="text-[var(--ellmgate-text-secondary)]">({formatRelativeTime(value, nowMs)})</span>
  {:else}
    <span class="text-[var(--ellmgate-text-secondary)]">Never</span>
  {/if}
{/snippet}

<div class="space-y-6">
  <a href="/agents" class="btn-ghost -ml-3 inline-flex items-center gap-1.5 px-3 py-1.5">
    <ArrowLeft class="h-4 w-4" strokeWidth={1.75} aria-hidden="true" /> Agent Fleet
  </a>

  <header class="space-y-3">
    <div class="flex flex-wrap items-center gap-x-3 gap-y-2">
      <h1 class="font-mono text-2xl font-semibold tracking-tight text-[var(--ellmgate-text)] [overflow-wrap:anywhere]">{agent.hostname}</h1>
      <div class="flex flex-wrap items-center gap-1.5" data-testid="agent-status-chips">
        {#if agent.revokedAt}
          <FleetStatusBadge label={REVOKED_VIEW.label} tone={REVOKED_VIEW.variant} description={REVOKED_VIEW.description} />
        {/if}
        <FleetStatusBadge label={connection.label} tone={connection.variant} description={connection.description} />
        {#if updateView}
          <FleetStatusBadge label={updateView.label} tone={updateView.variant} description={updateView.description} />
        {/if}
      </div>
    </div>
    <div class="flex flex-wrap items-center justify-between gap-3">
      <p class="text-sm text-[var(--ellmgate-text-secondary)]">
        {clientLabel} client of {agent.userDisplayName ?? agent.userEmail ?? "an unknown user"}, as reported in its last heartbeat. Read only.
      </p>
      {#if elevatedHref}
        <a
          href={elevatedHref}
          class="btn-secondary inline-flex shrink-0 items-center gap-2 whitespace-nowrap"
          title={ELEVATED_SHORTCUT_HINT}
          data-testid="agent-elevated-shortcut"
        >
          <ShieldCheck class="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
          {ELEVATED_SHORTCUT_LABEL}
        </a>
      {/if}
    </div>
  </header>

  {#if callout}
    <div
      class="alert {callout.tone === 'error' ? 'alert-error' : 'alert-warning'}"
      role="status"
      data-testid={callout.testId}
    >
      <TriangleAlert class="mt-0.5 h-4 w-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
      <div class="space-y-0.5">
        <p class="font-semibold">{callout.title}</p>
        <p>{callout.body}</p>
      </div>
    </div>
  {/if}

  <div class="grid items-start gap-6 xl:grid-cols-2">
    <div class="grid gap-6">
      <section class="card detail-card" aria-labelledby="client-heading">
        <h2 id="client-heading" class="detail-heading">Client</h2>
        <dl class="detail-list">
          <div class="detail-row">
            <dt>App</dt>
            <dd class="flex items-center gap-1.5">
              <ClientIcon class="h-4 w-4 text-[var(--ellmgate-text-secondary)]" strokeWidth={1.75} aria-hidden="true" />
              {clientLabel}
            </dd>
          </div>
          <div class="detail-row">
            <dt>App version</dt>
            <dd class="font-mono tabular-nums">{agent.agentVersion}</dd>
          </div>
          <div class="detail-row">
            <dt>Engine version</dt>
            <dd class="font-mono tabular-nums">
              {#if agent.engineVersion}{agent.engineVersion}{:else}<span class="font-sans text-[var(--ellmgate-text-secondary)]">Not reported</span>{/if}
            </dd>
          </div>
          <div class="detail-row">
            <dt>Update status</dt>
            <dd data-testid="agent-update-status">
              {#if updateView}
                <FleetStatusBadge label={updateView.label} tone={updateView.variant} />
                <p class="mt-1.5 text-xs text-[var(--ellmgate-text-secondary)]">{updateView.description}</p>
              {:else}
                <span class="text-[var(--ellmgate-text-secondary)]">Not rated. Integrations run no engine.</span>
              {/if}
            </dd>
          </div>
          <div class="detail-row">
            <dt>Console version</dt>
            <dd class="font-mono tabular-nums">{agent.consoleVersion}</dd>
          </div>
        </dl>
      </section>

      <section class="card detail-card" aria-labelledby="policy-heading">
        <h2 id="policy-heading" class="detail-heading">Policy and configuration</h2>
        <dl class="detail-list">
          <div class="detail-row">
            <dt>Client supports</dt>
            <dd>
              {#if agent.configContract === null}
                <span class="text-[var(--ellmgate-text-secondary)]">Not reported</span>
              {:else}
                Policy contract <span class="font-mono tabular-nums">{agent.configContract}</span>
              {/if}
            </dd>
          </div>
          <div class="detail-row">
            <dt>Console sends</dt>
            <dd>Policy contract <span class="font-mono tabular-nums">{agent.supportedContract}</span></dd>
          </div>
          <div class="detail-row">
            <dt>Current policy needs</dt>
            <dd>Policy contract <span class="font-mono tabular-nums">{agent.requiredContract}</span> or newer</dd>
          </div>
          <div class="detail-row">
            <dt>Reported problem</dt>
            <dd>
              {#if refusal}
                <span class="text-[var(--ellmgate-text)]">{refusal}</span>
              {:else}
                <span class="text-[var(--ellmgate-text-secondary)]">None</span>
              {/if}
            </dd>
          </div>
          {#if agent.consoleSignals.length > 0}
            <div class="detail-row">
              <dt>Not recognised</dt>
              <dd>
                <ul class="space-y-1.5" data-testid="agent-console-signals">
                  {#each agent.consoleSignals as signal, index (index)}
                    <li>
                      {signalReasonLabel(signal.reason)}
                      <span class="block text-xs text-[var(--ellmgate-text-secondary)]">
                        {#if nowMs === null}Last seen{:else}Last seen <time datetime={signal.lastSeenAt} title={formatDateTime(signal.lastSeenAt)}>{formatRelativeTime(signal.lastSeenAt, nowMs)}</time>{/if}
                      </span>
                    </li>
                  {/each}
                </ul>
              </dd>
            </div>
          {/if}
        </dl>
      </section>
    </div>

    <section class="card detail-card" aria-labelledby="device-heading">
      <h2 id="device-heading" class="detail-heading">Device</h2>
      <dl class="detail-list">
        <div class="detail-row">
          <dt>User</dt>
          <dd class="min-w-0">
            <span class="block truncate" title={agent.userDisplayName ?? "Unknown"}>{agent.userDisplayName ?? "Unknown"}</span>
            {#if agent.userEmail}
              <span class="block truncate text-xs text-[var(--ellmgate-text-secondary)]" title={agent.userEmail}>{agent.userEmail}</span>
            {/if}
          </dd>
        </div>
        <div class="detail-row">
          <dt>Hostname</dt>
          <dd class="font-mono [overflow-wrap:anywhere]">{agent.hostname}</dd>
        </div>
        <div class="detail-row">
          <dt>Machine UPN</dt>
          <dd class="[overflow-wrap:anywhere]">
            {#if agent.machineUpn}
              {agent.machineUpn}
              {#if agent.upnMismatch}
                <span class="mt-1 flex"><Badge variant="red">UPN mismatch</Badge></span>
              {/if}
            {:else}
              <span class="text-[var(--ellmgate-text-secondary)]">Not reported</span>
            {/if}
          </dd>
        </div>
        <div class="detail-row">
          <dt>Connection</dt>
          <dd class="flex flex-wrap gap-1.5">
            <FleetStatusBadge label={connection.label} tone={connection.variant} description={connection.description} />
            {#if agent.revokedAt}
              <FleetStatusBadge label={REVOKED_VIEW.label} tone={REVOKED_VIEW.variant} description={REVOKED_VIEW.description} />
            {/if}
          </dd>
        </div>
        {#if agent.revokedAt}
          <div class="detail-row">
            <dt>Revoked</dt>
            <dd>{@render when(agent.revokedAt)}</dd>
          </div>
        {/if}
        <div class="detail-row">
          <dt>Last heartbeat</dt>
          <dd>{@render when(agent.lastHeartbeatAt)}</dd>
        </div>
        <div class="detail-row">
          <dt>Registered</dt>
          <dd>{@render when(agent.createdAt)}</dd>
        </div>
        <div class="detail-row">
          <dt>Uptime</dt>
          <dd class="tabular-nums">{formatUptime(agent.uptimeSeconds)}</dd>
        </div>
        <div class="detail-row">
          <dt>Sessions</dt>
          <dd class="tabular-nums">{pluralize(agent.sessionCount, "active session", "active sessions")}</dd>
        </div>
      </dl>
    </section>
  </div>
</div>

<style>
  .detail-card {
    padding: 1.25rem 1.25rem 0.5rem;
  }

  .detail-heading {
    margin-bottom: 0.5rem;
    font-size: 0.75rem;
    line-height: 1rem;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--ellmgate-text-secondary);
  }

  .detail-list {
    font-size: 0.875rem;
    line-height: 1.25rem;
    color: var(--ellmgate-text);
  }

  .detail-row {
    display: grid;
    grid-template-columns: 9.5rem minmax(0, 1fr);
    gap: 1rem;
    padding: 0.625rem 0;
    border-top: 1px solid color-mix(in srgb, var(--ellmgate-border) 70%, transparent);
  }

  .detail-row:first-child {
    border-top: 0;
  }

  .detail-row dt {
    color: var(--ellmgate-text-secondary);
  }
</style>
