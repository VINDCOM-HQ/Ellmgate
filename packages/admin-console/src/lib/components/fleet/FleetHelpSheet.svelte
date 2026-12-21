<script lang="ts">
  import Sheet from "#lib/components/Sheet.svelte"
  import { AGENT_UPDATE_FILTER_OPTIONS, agentUpdateStatusView } from "#lib/agent-update-status.ts"
  import { CONNECTION_STATUSES, REVOKED_VIEW, connectionStatusView } from "#lib/agent-fleet-view.ts"
  import FleetStatusBadge from "./FleetStatusBadge.svelte"

  let { open = $bindable(false) }: { open?: boolean } = $props()

  const COLUMNS: ReadonlyArray<{ name: string; text: string }> = [
    { name: "Device", text: "Hostname and machine UPN. Select the hostname to open the device details. A UPN mismatch badge appears when the machine UPN does not match the signed-in user." },
    { name: "User", text: "Display name and email of the signed-in user." },
    { name: "Client", text: "Desktop, TUI, VS Code, WebUI, CLI or the integration label, with the version the app reports and the engine version when it differs. Hover for both. Each machine registers once per signed-in user." },
    { name: "Connection", text: "Online, stale or offline from the last heartbeat, and how long ago it arrived. Hover for the exact time. Revoked devices also show Revoked." },
    { name: "Update", text: "How the client compares with this console. Integrations run no engine, so they are not rated." },
    { name: "Activity", text: "Active sessions the agent reports, and the time since it registered on this machine." },
    { name: "This month", text: "Tokens (input plus output) and estimated cost of the signed-in user in the current UTC month, across all of that user's devices." },
    { name: "Actions", text: "Revoke blocks a device until an administrator restores it. Clean up removes the record of an offline device without blocking it. Integrations link to their integration key instead." },
  ]
</script>

<Sheet bind:open title="Agent Fleet" width="2xl">
  {#snippet content()}
    <div class="space-y-7 px-6 py-5 text-sm text-[var(--ellmgate-text)]">
      <p class="text-[var(--ellmgate-text-secondary)]">
        Every device and integration that runs an Ellmgate agent. The page refreshes every 30 seconds and shows
        connection, client versions, usage and lifecycle.
      </p>

      <section class="space-y-3">
        <h3 class="font-semibold">Overview</h3>
        <p class="text-[var(--ellmgate-text-secondary)]">
          The three cards at the top summarise the fleet. Select a connection or update chip to show only those agents
          in the table; select it again to show everyone. Usage covers the current UTC calendar month.
        </p>
        <ul class="space-y-2">
          {#each CONNECTION_STATUSES as status (status)}
            {@const view = connectionStatusView(status)}
            <li class="flex items-start gap-3">
              <span class="w-24 shrink-0"><FleetStatusBadge label={view.label} tone={view.variant} /></span>
              <span class="text-[var(--ellmgate-text-secondary)]">{view.description}</span>
            </li>
          {/each}
          <li class="flex items-start gap-3">
            <span class="w-24 shrink-0"><FleetStatusBadge label={REVOKED_VIEW.label} tone={REVOKED_VIEW.variant} /></span>
            <span class="text-[var(--ellmgate-text-secondary)]">{REVOKED_VIEW.description}</span>
          </li>
        </ul>
      </section>

      <section class="space-y-3">
        <h3 class="font-semibold">Client updates</h3>
        <ul class="space-y-2">
          {#each AGENT_UPDATE_FILTER_OPTIONS as option (option.value)}
            {@const view = agentUpdateStatusView(option.value)}
            <li class="flex items-start gap-3">
              <span class="w-48 shrink-0"><FleetStatusBadge label={view.label} tone={view.variant} /></span>
              <span class="text-[var(--ellmgate-text-secondary)]">{view.description}</span>
            </li>
          {/each}
        </ul>
        <p class="text-[var(--ellmgate-text-secondary)]">
          The console never refuses a client because of its version and always sends the current policy. Nothing is
          blocked because of a version difference, so roll out updates when it suits you. Deployment versions lists this
          console and every gateway that reported in the last 24 hours, and the reports this console did not recognise in
          the last 7 days.
        </p>
      </section>

      <section class="space-y-3">
        <h3 class="font-semibold">Filters</h3>
        <p class="text-[var(--ellmgate-text-secondary)]">
          Search matches user name, email, hostname, machine UPN or integration label. Narrow the list by client type or
          by whether the user has usage this month, sort it, or show only UPN mismatches. An active filter shows its value
          on its pill; clear one with the × beside it or use Clear all.
        </p>
      </section>

      <section class="space-y-3">
        <h3 class="font-semibold">Columns</h3>
        <dl class="divide-y divide-[var(--ellmgate-border)] rounded-lg border border-[var(--ellmgate-border)]">
          {#each COLUMNS as column (column.name)}
            <div class="grid grid-cols-[7rem_1fr] gap-4 px-4 py-2.5">
              <dt class="font-medium">{column.name}</dt>
              <dd class="text-[var(--ellmgate-text-secondary)]">
                {column.text}
                {#if column.name === "Actions"}
                  <a href="/integration-access-keys" class="link-primary">Integration Access Keys</a>.
                {/if}
              </dd>
            </div>
          {/each}
        </dl>
      </section>

      <section class="space-y-3">
        <h3 class="font-semibold">Clean up and revoke</h3>
        <p class="text-[var(--ellmgate-text-secondary)]">
          <strong class="font-medium text-[var(--ellmgate-text)]">Clean up offline registrations</strong>, in the More
          actions menu, removes the records of every offline device, including devices that never sent a heartbeat, to
          tidy up entries from reinstalled machines. It is housekeeping, not a block: devices re-register on their next
          heartbeat. Integrations and revoked devices are kept.
        </p>
        <p class="text-[var(--ellmgate-text-secondary)]">
          <strong class="font-medium text-[var(--ellmgate-text)]">Revoke</strong> blocks a device at its next heartbeat.
          The block survives sign-out and sign-in on the same machine, and the record cannot be cleaned up, until an
          administrator restores it. Every revoke, restore and clean-up is recorded in the audit trail.
        </p>
      </section>
    </div>
  {/snippet}
  {#snippet footer()}
    <div class="flex justify-end px-6 py-4"><button class="btn-primary" onclick={() => { open = false }}>Got it</button></div>
  {/snippet}
</Sheet>
