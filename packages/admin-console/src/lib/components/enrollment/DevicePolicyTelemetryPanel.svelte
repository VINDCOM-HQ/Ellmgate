<script lang="ts">
  import { onMount } from "svelte"
  import { DevicePolicyTelemetry } from "@vindcom/platform-core/schemas/device-policy-telemetry"
  import PanelSkeleton from "#lib/components/PanelSkeleton.svelte"
  import { EnrollmentApi } from "#lib/enrollment/enrollment-api.ts"
  import {
    categoryLabel,
    categoryRows,
    clientLabel,
    deviceStatusBadge,
    evidenceSummary,
    insufficientSteps,
    safeVerdict,
    windowLabel,
  } from "#lib/enrollment/device-policy-telemetry-view.ts"
  import { formatTimestamp } from "#lib/enrollment/enrollment-view.ts"

  let report = $state<DevicePolicyTelemetry.Report | null>(null)
  let topWindow = $state<DevicePolicyTelemetry.Window>(DevicePolicyTelemetry.DEFAULT_TOP_WINDOW)
  let loadError = $state("")
  let busy = $state(false)

  const rows = $derived(report ? categoryRows(report.windows) : [])
  const verdict = $derived(report ? safeVerdict(report.safeToEnforce) : null)
  const steps = $derived(report ? insufficientSteps(report.safeToEnforce) : [])

  async function load(window: DevicePolicyTelemetry.Window): Promise<void> {
    busy = true
    loadError = ""
    try {
      report = await EnrollmentApi.devicePolicyTelemetry(window)
      topWindow = window
    } catch {
      loadError = "The device policy telemetry could not be loaded."
    } finally {
      busy = false
    }
  }

  onMount(() => load(topWindow))
</script>

<div id="device-policy-telemetry" class="card space-y-5 p-5" data-testid="device-policy-telemetry">
  <div>
    <h2 class="text-base font-semibold text-[var(--ellmgate-text)]">Would-refuse telemetry</h2>
    <p class="mt-0.5 text-xs text-[var(--ellmgate-text-secondary)]">
      Gateway requests that Require enrolled device refused, or would refuse under Enforce while it runs in Report only.
      Refreshed at most once a minute.
    </p>
  </div>

  {#if loadError}
    <div class="alert-error rounded-lg px-3 py-2 text-sm" role="alert">{loadError}</div>
  {:else if !report || !verdict}
    <PanelSkeleton />
  {:else}
    <div class="flex flex-wrap items-start gap-3" data-testid="safe-to-enforce">
      <span class={verdict.badge.className}>{verdict.badge.label}</span>
      <p class="text-sm text-[var(--ellmgate-text)]">{verdict.detail}</p>
    </div>

    {#if steps.length > 0}
      <ul class="space-y-2" data-testid="insufficient-data">
        {#each steps as step (step.reason)}
          <li class="text-sm">
            <p class="text-[var(--ellmgate-text)]">{step.problem}</p>
            <p class="text-xs text-[var(--ellmgate-text-secondary)]">Next step: {step.nextStep}</p>
          </li>
        {/each}
      </ul>
    {/if}

    <p class="text-xs text-[var(--ellmgate-text-secondary)]" data-testid="gateway-evidence">
      {evidenceSummary(report.safeToEnforce.evidence)}
    </p>

    <table class="data-table" data-testid="would-refuse-by-reason">
      <thead>
        <tr>
          <th>Reason</th>
          {#each report.windows as summary (summary.window)}
            <th>{windowLabel(summary.window)}</th>
          {/each}
        </tr>
      </thead>
      <tbody>
        {#each rows as row (row.category)}
          <tr>
            <td>{row.label}</td>
            {#each row.cells as cell (cell.window)}
              <td class="font-mono tabular-nums">{cell.requests} <span class="text-xs text-[var(--ellmgate-text-secondary)]">({cell.users} users)</span></td>
            {/each}
          </tr>
        {/each}
        <tr>
          <td class="font-medium">All reasons</td>
          {#each report.windows as summary (summary.window)}
            <td class="font-mono tabular-nums">
              {summary.requests}
              <span class="text-xs text-[var(--ellmgate-text-secondary)]">
                ({summary.wouldRefuseRequests} would refuse, {summary.refusedRequests} refused)
              </span>
            </td>
          {/each}
        </tr>
      </tbody>
    </table>

    <div class="flex flex-wrap items-center gap-2">
      <span class="text-sm font-medium text-[var(--ellmgate-text)]">Top devices and clients over</span>
      {#each DevicePolicyTelemetry.WINDOWS as window (window)}
        <button
          class={window === topWindow ? "btn-secondary text-sm" : "btn-ghost text-sm"}
          aria-pressed={window === topWindow}
          disabled={busy}
          onclick={() => load(window)}
        >
          {windowLabel(window)}
        </button>
      {/each}
    </div>

    <p class="text-xs text-[var(--ellmgate-text-secondary)]" data-testid="device-flags">
      Of the {report.top.flags.scannedDevices} most-refused devices, {report.top.flags.cloneSuspectedDevices} are flagged
      as a possible clone and {report.top.flags.unenrolledDevices} are unenrolled.
    </p>

    <table class="data-table" data-testid="top-refused-devices">
      <thead>
        <tr><th>Device (reported hostname)</th><th>Requests</th><th>Users</th><th>Reasons</th><th>Status</th><th>Last seen</th></tr>
      </thead>
      <tbody>
        {#each report.top.devices as device (device.enrollmentId)}
          <tr>
            <td>
              {device.reportedHostname ?? "Not reported"}
              {#if device.possibleClone}<span class="badge badge-amber ml-1">Possible clone</span>{/if}
              <div class="font-mono text-xs text-[var(--ellmgate-text-secondary)]">{device.enrollmentId}</div>
            </td>
            <td class="font-mono tabular-nums">{device.requests}</td>
            <td class="font-mono tabular-nums">{device.users}</td>
            <td class="text-xs text-[var(--ellmgate-text-secondary)]">{device.categories.map(categoryLabel).join("; ")}</td>
            <td><span class={deviceStatusBadge(device.status).className}>{deviceStatusBadge(device.status).label}</span></td>
            <td>{formatTimestamp(device.lastSeenAt)}</td>
          </tr>
        {:else}
          <tr><td colspan="6" class="text-sm text-[var(--ellmgate-text-secondary)]">No device was refused in this window.</td></tr>
        {/each}
      </tbody>
    </table>

    <table class="data-table" data-testid="top-refused-clients">
      <thead><tr><th>Client</th><th>Requests</th><th>Users</th></tr></thead>
      <tbody>
        {#each report.top.clients as client (`${client.issuer}:${client.clientId}`)}
          <tr>
            <td class="font-mono text-sm">{clientLabel(client)}</td>
            <td class="font-mono tabular-nums">{client.requests}</td>
            <td class="font-mono tabular-nums">{client.users}</td>
          </tr>
        {:else}
          <tr><td colspan="3" class="text-sm text-[var(--ellmgate-text-secondary)]">No client was refused in this window.</td></tr>
        {/each}
      </tbody>
    </table>
  {/if}
</div>
