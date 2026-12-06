<script lang="ts">
  import { MonitorSmartphone } from "@lucide/svelte"
  import type { EnrollmentToken } from "@vindcom/platform-core/schemas/enrollment-token"
  import EmptyState from "#lib/components/EmptyState.svelte"
  import LoadingSkeleton from "#lib/components/LoadingSkeleton.svelte"
  import {
    activationBadge,
    attestationLabel,
    canRevoke,
    cloneBadge,
    formatTimestamp,
    platformLabel,
    shortThumbprint,
    userKeyUsage,
  } from "#lib/enrollment/enrollment-view.ts"

  let {
    activations,
    loading,
    selected = $bindable([]),
    onrevoke,
    onusers,
  }: {
    activations: readonly EnrollmentToken.Activation[]
    loading: boolean
    selected?: string[]
    onrevoke: (activation: EnrollmentToken.Activation) => void
    onusers: (activation: EnrollmentToken.Activation) => void
  } = $props()

  let revocable = $derived(activations.filter(canRevoke).map((activation) => activation.id))
  let allSelected = $derived(revocable.length > 0 && revocable.every((id) => selected.includes(id)))

  function toggle(id: string): void {
    selected = selected.includes(id) ? selected.filter((value) => value !== id) : [...selected, id]
  }

  function toggleAll(): void {
    selected = allSelected ? [] : [...revocable]
  }
</script>

<table class="data-table">
  <thead>
    <tr>
      <th class="w-8">
        <input
          type="checkbox"
          aria-label="Select every enrolled device"
          checked={allSelected}
          disabled={revocable.length === 0}
          onchange={toggleAll}
        />
      </th>
      <th>Hostname (reported)</th>
      <th>Platform (reported)</th>
      <th>Status</th>
      <th>Device key</th>
      <th>Attestation</th>
      <th>Users</th>
      <th>Token</th>
      <th>Enrolled</th>
      <th>Last heartbeat</th>
      <th><span class="sr-only">Actions</span></th>
    </tr>
  </thead>
  <tbody>
    {#if loading}
      <LoadingSkeleton colspan={11} columns={11} />
    {:else if activations.length === 0}
      <EmptyState
        icon={MonitorSmartphone}
        colspan={11}
        title="No enrolled devices"
        message="Devices appear here after they redeem an enrolment token."
      />
    {:else}
      {#each activations as activation (activation.id)}
        {@const badge = activationBadge(activation)}
        {@const usage = userKeyUsage(activation)}
        {@const clone = cloneBadge(activation)}
        <tr>
          <td>
            {#if canRevoke(activation)}
              <input
                type="checkbox"
                aria-label={`Select ${activation.reportedHostname ?? "device"}`}
                checked={selected.includes(activation.id)}
                onchange={() => toggle(activation.id)}
              />
            {/if}
          </td>
          <td class="font-mono text-sm text-[var(--ellmgate-text)]">
            {activation.reportedHostname ?? "Not reported"}
            {#if clone}
              <span class="{clone.className} ml-1 font-sans" title={clone.title} data-testid="possible-clone">{clone.label}</span>
            {/if}
          </td>
          <td class="text-sm text-[var(--ellmgate-text-secondary)]">
            {platformLabel(activation.reportedPlatform)}{activation.reportedArch ? ` ${activation.reportedArch}` : ""}
          </td>
          <td><span class={badge.className}>{badge.label}</span></td>
          <td class="font-mono text-xs text-[var(--ellmgate-text-secondary)]" title={activation.deviceKeyThumbprint ?? ""}>
            {shortThumbprint(activation.deviceKeyThumbprint)}
          </td>
          <td class="text-sm text-[var(--ellmgate-text-secondary)]">{attestationLabel(activation)}</td>
          <td>
            <button
              type="button"
              class="btn-ghost text-xs"
              aria-label={`Show the users of ${activation.reportedHostname ?? "this device"}`}
              onclick={() => onusers(activation)}
            >
              {usage.label}
            </button>
            {#if usage.atCap}
              <span class="badge badge-amber">At limit</span>
            {/if}
          </td>
          <td class="text-sm text-[var(--ellmgate-text-secondary)]">{activation.tokenLabel ?? "Deleted token"}</td>
          <td class="text-sm text-[var(--ellmgate-text-secondary)]">{formatTimestamp(activation.createdAt)}</td>
          <td class="text-sm text-[var(--ellmgate-text-secondary)]">{formatTimestamp(activation.lastHeartbeatAt)}</td>
          <td class="text-right">
            {#if canRevoke(activation)}
              <button type="button" class="btn-ghost-destructive text-xs" onclick={() => onrevoke(activation)}>
                Revoke
              </button>
            {/if}
          </td>
        </tr>
      {/each}
    {/if}
  </tbody>
</table>
