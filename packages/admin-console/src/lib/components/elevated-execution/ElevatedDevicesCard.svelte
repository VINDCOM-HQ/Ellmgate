<script lang="ts">
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { onMount } from "svelte"
  import { MonitorCog } from "@lucide/svelte"
  import Badge from "#lib/components/Badge.svelte"
  import {
    kindLabel,
    modeBadge,
    modeLabel,
    type Mode,
  } from "#lib/components/elevated-execution/elevated-execution-view.ts"

  type DeviceReport = {
    readonly registrationId: string
    readonly userName: string | null
    readonly userEmail: string | null
    readonly hostname: string
    readonly agentType: string
    readonly kinds: readonly string[]
    readonly reportedAt: string
    readonly activationId: string | null
    readonly mode: Mode
  }

  type Refusal = {
    readonly id: string
    readonly at: string
    readonly userEmail: string | null
    readonly toolName: string | null
    readonly agentType: string | null
    readonly deviceHostname: string | null
  }

  let { refreshKey = 0 }: { refreshKey?: number } = $props()

  let devices = $state<readonly DeviceReport[]>([])
  let refusals = $state<readonly Refusal[]>([])
  let loading = $state(true)
  let failed = $state(false)

  async function load(): Promise<void> {
    loading = true
    try {
      const response = await consoleFetch("/api/v1/elevated-execution/reports")
      if (!response.ok) {
        failed = true
        return
      }
      const body = (await response.json()) as { data: { devices: DeviceReport[]; refusals: Refusal[] } }
      devices = body.data.devices
      refusals = body.data.refusals
      failed = false
    } catch {
      failed = true
    } finally {
      loading = false
    }
  }

  onMount(load)

  $effect(() => {
    if (refreshKey > 0) void load()
  })

  function when(iso: string): string {
    return new Date(iso).toLocaleString()
  }
</script>

<section class="card space-y-4 p-4" data-testid="elevated-devices">
  <div class="flex items-center gap-2">
    <MonitorCog class="h-4 w-4 text-[var(--ellmgate-text-secondary)]" strokeWidth={1.75} />
    <h2 class="text-sm font-semibold text-[var(--ellmgate-text)]">Devices running elevated</h2>
  </div>
  <p class="text-sm text-[var(--ellmgate-text-secondary)]">
    Devices whose engine reported running with administrator or root rights in the last 7 days, with the result each
    person gets there. A device reporting elevated with no exception is recorded in the audit log once a day.
  </p>

  {#if loading}
    <p class="text-sm text-[var(--ellmgate-text-secondary)]">Loading device reports...</p>
  {:else if failed}
    <p class="text-sm text-[var(--ellmgate-text-secondary)]">Device reports could not be loaded.</p>
  {:else if devices.length === 0}
    <p class="text-sm text-[var(--ellmgate-text-secondary)]" data-testid="elevated-devices-empty">
      No device has reported running elevated in the last 7 days.
    </p>
  {:else}
    <div class="overflow-x-auto">
      <table class="data-table">
        <thead>
          <tr><th>Device</th><th>Person</th><th>Client</th><th>Why elevated</th><th>Reported</th><th>Result</th></tr>
        </thead>
        <tbody>
          {#each devices as device (device.registrationId)}
            <tr>
              <td>
                <span class="font-mono text-[var(--ellmgate-text)]">{device.hostname}</span>
                {#if device.activationId === null}
                  <span class="badge badge-gray ml-1">Not enrolled</span>
                {/if}
              </td>
              <td class="text-[var(--ellmgate-text)]">{device.userName ?? device.userEmail ?? "Unknown"}</td>
              <td class="text-[var(--ellmgate-text-secondary)]">{device.agentType}</td>
              <td class="text-xs text-[var(--ellmgate-text-secondary)]">{device.kinds.map(kindLabel).join(", ")}</td>
              <td class="text-xs text-[var(--ellmgate-text-secondary)]">{when(device.reportedAt)}</td>
              <td><Badge variant={modeBadge(device.mode)}>{modeLabel(device.mode)}</Badge></td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  {/if}

  <div class="space-y-2 border-t border-[var(--ellmgate-border)] pt-4">
    <h3 class="text-sm font-semibold text-[var(--ellmgate-text)]">Recent elevated refusals</h3>
    <p class="text-xs text-[var(--ellmgate-text-secondary)]">
      Tool calls the engine refused because it ran elevated, from device audit events in the last 30 days. The machine
      hostname in device audit events is recorded only with Enterprise audit detail, so the device shown is the enrolled
      device that sent the event, when known.
    </p>
    {#if !loading && !failed && refusals.length === 0}
      <p class="text-sm text-[var(--ellmgate-text-secondary)]" data-testid="elevated-refusals-empty">
        No elevated refusals in the last 30 days.
      </p>
    {:else if refusals.length > 0}
      <div class="overflow-x-auto">
        <table class="data-table">
          <thead>
            <tr><th>Time</th><th>Person</th><th>Tool</th><th>Client</th><th>Device</th></tr>
          </thead>
          <tbody>
            {#each refusals as refusal (refusal.id)}
              <tr>
                <td class="text-xs text-[var(--ellmgate-text-secondary)]">{when(refusal.at)}</td>
                <td class="text-[var(--ellmgate-text)]">{refusal.userEmail ?? "Unknown"}</td>
                <td class="font-mono text-xs text-[var(--ellmgate-text)]">{refusal.toolName ?? "—"}</td>
                <td class="text-[var(--ellmgate-text-secondary)]">{refusal.agentType ?? "—"}</td>
                <td class="font-mono text-xs text-[var(--ellmgate-text-secondary)]">{refusal.deviceHostname ?? "—"}</td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
  </div>
</section>
