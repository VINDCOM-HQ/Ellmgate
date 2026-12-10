<script lang="ts">
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { onMount } from "svelte"
  import { MonitorSmartphone } from "@lucide/svelte"
  import {
    attentionOf,
    clientLabel,
    deliveryBadge,
    lastFindingText,
    lastSeenText,
    readDeviceReporting,
    reportingSummaryText,
    shortDeviceId,
    silentBadge,
    type DeviceReporting,
  } from "#lib/components/audit/device-reporting-view.ts"

  let report = $state<DeviceReporting | null>(null)
  let loading = $state(true)
  let failed = $state(false)

  onMount(async () => {
    try {
      const response = await consoleFetch("/api/v1/audit-trail/device-reporting")
      report = response.ok ? readDeviceReporting(await response.json()) : null
      failed = report === null
    } catch {
      failed = true
    } finally {
      loading = false
    }
  })
</script>

<div class="card p-4 space-y-3" data-testid="device-reporting">
  <div class="flex items-center gap-2">
    <MonitorSmartphone class="h-4 w-4 text-[var(--ellmgate-text-secondary)]" strokeWidth={1.75} />
    <h2 class="text-sm font-semibold text-[var(--ellmgate-text)]">Device reporting</h2>
  </div>
  <p class="text-sm text-[var(--ellmgate-text-secondary)]">
    How each device delivers its audit trail. Devices set to OS log only keep their records in the device's OS log and
    send the console signed reports of the sequences written, so missing reports show here and covered sequences are
    not counted as gaps.
  </p>

  {#if loading}
    <p class="text-sm text-[var(--ellmgate-text-secondary)]">Loading device reporting...</p>
  {:else if failed || !report}
    <p class="text-sm text-[var(--ellmgate-text-secondary)]">Device reporting could not be loaded.</p>
  {:else if report.devices.length === 0}
    <p class="text-sm text-[var(--ellmgate-text-secondary)]" data-testid="device-reporting-empty">
      No device has sent audit records or OS log reports yet.
    </p>
  {:else}
    <p class="text-sm text-[var(--ellmgate-text)]" data-testid="device-reporting-summary">{reportingSummaryText(report)}</p>
    <div class="overflow-x-auto">
      <table class="data-table">
        <thead>
          <tr>
            <th>Device</th>
            <th>Client</th>
            <th>Delivery</th>
            <th>Last report or record</th>
            <th>Last sequence</th>
            <th>Records reported</th>
            <th>Integrity alerts</th>
            <th>Findings</th>
          </tr>
        </thead>
        <tbody>
          {#each report.devices as device (device.deviceId)}
            {@const delivery = deliveryBadge(device)}
            {@const silent = silentBadge(device)}
            {@const lastFinding = lastFindingText(device)}
            <tr data-attention={attentionOf(device) ?? undefined}>
              <td class="font-mono text-xs" title={device.deviceId}>{shortDeviceId(device.deviceId)}</td>
              <td>{clientLabel(device.agentType)}</td>
              <td>
                <div class="flex flex-wrap items-center gap-1">
                  <span class={delivery.className}>{delivery.label}</span>
                  {#if silent}
                    <span class={silent.className}>{silent.label}</span>
                  {/if}
                </div>
              </td>
              <td class="whitespace-nowrap">{lastSeenText(device)}</td>
              <td class="font-mono tabular-nums">{device.lastSequence ?? "-"}</td>
              <td class="font-mono tabular-nums">{device.reportedRecords.toLocaleString("en-AU")}</td>
              <td class="font-mono tabular-nums">
                {#if device.integrityAlerts > 0}
                  <span class="badge badge-amber">{device.integrityAlerts.toLocaleString("en-AU")}</span>
                {:else}
                  0
                {/if}
              </td>
              <td>
                {#if device.findings > 0}
                  <div class="flex flex-col gap-0.5">
                    <span class="badge badge-red w-fit">{device.findings.toLocaleString("en-AU")}</span>
                    {#if lastFinding}
                      <span class="text-xs text-[var(--ellmgate-text-secondary)]">{lastFinding}</span>
                    {/if}
                  </div>
                {:else}
                  <span class="font-mono tabular-nums">0</span>
                {/if}
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  {/if}
</div>

<style>
  tr[data-attention="silent"] td:first-child {
    box-shadow: inset 3px 0 0 var(--ellmgate-warning);
  }

  tr[data-attention="findings"] td:first-child {
    box-shadow: inset 3px 0 0 var(--ellmgate-error);
  }
</style>
