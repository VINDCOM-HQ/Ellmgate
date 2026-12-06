<script lang="ts">
  import { onMount } from "svelte"
  import type { EnrollmentAdoption } from "@vindcom/platform-core/schemas/enrollment-adoption"
  import type { EnrollmentToken } from "@vindcom/platform-core/schemas/enrollment-token"
  import PanelSkeleton from "#lib/components/PanelSkeleton.svelte"
  import { EnrollmentApi } from "#lib/enrollment/enrollment-api.ts"
  import {
    attestedShare,
    bindingLabel,
    deviceSessionsLabel,
    formatPercent,
    keyPlatformLabel,
    stateLabel,
    stateRows,
  } from "#lib/enrollment/adoption-view.ts"
  import { formatTimestamp, platformLabel } from "#lib/enrollment/enrollment-view.ts"

  type State = EnrollmentToken.AttestationState

  let report = $state<EnrollmentAdoption.Report | null>(null)
  let loadError = $state("")
  let openState = $state<State | null>(null)
  let devices = $state<EnrollmentToken.Activation[]>([])
  let devicesCursor = $state<string | null>(null)
  let refusedOpen = $state(false)
  let refused = $state<EnrollmentAdoption.UserRow[]>([])
  let refusedCursor = $state<string | null>(null)
  let busy = $state(false)
  let drillError = $state("")

  const rows = $derived(report ? stateRows(report) : [])

  async function load(): Promise<void> {
    loadError = ""
    try {
      report = await EnrollmentApi.adoptionReport()
    } catch {
      loadError = "The fleet adoption report could not be loaded."
    }
  }

  async function moreDevices(state: State): Promise<void> {
    busy = true
    drillError = ""
    try {
      const page = await EnrollmentApi.adoptionDevices(state, devicesCursor)
      devices = [...devices, ...page.data]
      devicesCursor = page.nextCursor
    } catch {
      drillError = "The devices could not be loaded."
    } finally {
      busy = false
    }
  }

  async function showState(state: State): Promise<void> {
    openState = state
    devices = []
    devicesCursor = null
    await moreDevices(state)
  }

  async function moreRefused(): Promise<void> {
    busy = true
    drillError = ""
    try {
      const page = await EnrollmentApi.adoptionUsers("refused", refusedCursor)
      refused = [...refused, ...page.data]
      refusedCursor = page.nextCursor
    } catch {
      drillError = "The users could not be loaded."
    } finally {
      busy = false
    }
  }

  async function showRefused(): Promise<void> {
    refusedOpen = true
    refused = []
    refusedCursor = null
    await moreRefused()
  }

  onMount(load)
</script>

<div id="adoption" class="card space-y-5 p-5" data-testid="adoption-panel">
  <div>
    <h2 class="text-base font-semibold text-[var(--ellmgate-text)]">Fleet adoption</h2>
    <p class="mt-0.5 text-xs text-[var(--ellmgate-text-secondary)]">
      Readiness for Require enrolled device. Hostname, platform and key protection are reported by the device.
    </p>
  </div>

  {#if loadError}
    <div class="alert-error rounded-lg px-3 py-2 text-sm" role="alert">{loadError}</div>
  {:else if !report}
    <PanelSkeleton />
  {:else}
    <p class="text-sm text-[var(--ellmgate-text)]" data-testid="adoption-headline">
      {attestedShare(report)} of {report.devices.total} active devices are machine-attested.
    </p>

    <table class="data-table" data-testid="adoption-states">
      <thead>
        <tr><th>Device state</th><th>Devices</th><th>Share</th><th>Next step</th><th><span class="sr-only">Actions</span></th></tr>
      </thead>
      <tbody>
        {#each rows as row (row.state)}
          <tr>
            <td><span class={row.badge.className}>{row.badge.label}</span> {row.label}</td>
            <td class="font-mono tabular-nums">{row.count}</td>
            <td class="font-mono tabular-nums">{row.percent}</td>
            <td class="text-xs text-[var(--ellmgate-text-secondary)]">{row.hint}</td>
            <td>
              <button class="btn-ghost text-sm" disabled={row.count === 0 || busy} onclick={() => showState(row.state)}>
                Show devices
              </button>
            </td>
          </tr>
        {/each}
      </tbody>
    </table>

    {#if drillError}
      <div class="alert-error rounded-lg px-3 py-2 text-sm" role="alert">{drillError}</div>
    {/if}

    {#if openState}
      <div data-testid="adoption-devices">
        <div class="mb-2 text-sm font-medium text-[var(--ellmgate-text)]">{stateLabel(openState)}</div>
        <table class="data-table">
          <thead><tr><th>Hostname (reported)</th><th>Platform (reported)</th><th>Last heartbeat</th></tr></thead>
          <tbody>
            {#each devices as device (device.id)}
              <tr>
                <td>{device.reportedHostname ?? "Not reported"}</td>
                <td>{platformLabel(device.reportedPlatform)}</td>
                <td>{formatTimestamp(device.lastHeartbeatAt)}</td>
              </tr>
            {/each}
          </tbody>
        </table>
        {#if devicesCursor}
          <button class="btn-ghost mt-2 text-sm" disabled={busy} onclick={() => openState && moreDevices(openState)}>
            Load more
          </button>
        {/if}
      </div>
    {/if}

    <div>
      <div class="mb-1 text-sm font-medium text-[var(--ellmgate-text)]">User keys</div>
      <p class="mb-2 text-xs text-[var(--ellmgate-text-secondary)]">
        {report.userKeys.total} active user keys; {formatPercent(report.userKeys.admitted)} would be admitted with the
        {report.attestationMaxAgeHours}-hour attestation window.
      </p>
      {#if report.userKeys.byBindingPlatform.length > 0}
        <table class="data-table" data-testid="adoption-user-keys">
          <thead><tr><th>Binding</th><th>Platform (reported)</th><th>Keys</th><th>Share</th><th>Admitted</th></tr></thead>
          <tbody>
            {#each report.userKeys.byBindingPlatform as group (`${group.binding}:${group.platform}`)}
              <tr>
                <td>{bindingLabel(group.binding)}</td>
                <td>{keyPlatformLabel(group.platform)}</td>
                <td class="font-mono tabular-nums">{group.count}</td>
                <td class="font-mono tabular-nums">{formatPercent(group)}</td>
                <td class="font-mono tabular-nums">{group.admitted}</td>
              </tr>
            {/each}
          </tbody>
        </table>
      {/if}
    </div>

    <div>
      <div class="mb-1 text-sm font-medium text-[var(--ellmgate-text)]">Agents without device proofs</div>
      <p class="mb-2 text-xs text-[var(--ellmgate-text-secondary)]">
        {report.proofLess.total} registrations seen in the last {report.windowDays} days send no device proof, by reported
        agent version.
      </p>
      {#if report.proofLess.total > 0}
        <ul class="flex flex-wrap gap-2" data-testid="adoption-versions">
          {#each report.proofLess.byAgentVersion as version (version.agentVersion)}
            <li class="badge badge-gray font-mono">{version.agentVersion}: {version.count} ({formatPercent(version)})</li>
          {/each}
          {#if report.proofLess.otherVersions.count > 0}
            <li class="badge badge-gray">Other versions: {report.proofLess.otherVersions.count}</li>
          {/if}
        </ul>
      {/if}
    </div>

    <div>
      <button class="btn-secondary text-sm" disabled={busy} onclick={showRefused}>Show users who would be refused</button>
      {#if refusedOpen}
        <table class="data-table mt-2" data-testid="adoption-refused">
          <thead><tr><th>User</th><th>Devices by tier</th></tr></thead>
          <tbody>
            {#each refused as user (user.userId)}
              <tr>
                <td>{user.displayName ?? user.email ?? user.userId}</td>
                <td class="text-xs text-[var(--ellmgate-text-secondary)]">{deviceSessionsLabel(user.deviceSessions)}</td>
              </tr>
            {:else}
              <tr><td colspan="2" class="text-sm text-[var(--ellmgate-text-secondary)]">No recently active user would be refused.</td></tr>
            {/each}
          </tbody>
        </table>
        {#if refusedCursor}
          <button class="btn-ghost mt-2 text-sm" disabled={busy} onclick={moreRefused}>Load more</button>
        {/if}
      {/if}
    </div>
  {/if}
</div>
