<script lang="ts">
  import { ChevronRight } from "@lucide/svelte"
  import Badge from "#lib/components/Badge.svelte"
  import { agentTypeBadge } from "#lib/agent-fleet-filters.ts"
  import { signalReasonLabel } from "#lib/agent-update-status.ts"
  import { formatDateTime, formatRelativeTime } from "#lib/agent-fleet-view.ts"
  import { gatewayStatusView, type FleetCompatibility } from "#lib/fleet-compatibility-view.ts"

  let {
    compatibility,
    failed,
    nowMs,
    signalsOpen = $bindable(false),
  }: {
    compatibility: FleetCompatibility | null
    failed: boolean
    nowMs: number
    signalsOpen?: boolean
  } = $props()
</script>

<section
  id="deployment-versions"
  class="card overflow-hidden scroll-mt-6"
  aria-labelledby="deployment-summary-heading"
  data-testid="deployment-summary"
>
  <div class="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-5 pt-4 pb-3">
    <h2 id="deployment-summary-heading" class="text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)]">
      Deployment versions
    </h2>
    <p class="text-xs text-[var(--ellmgate-text-secondary)]">Clients are rated against this console. Gateways that reported in the last 24 hours.</p>
  </div>

  <div class="overflow-x-auto">
    <table class="data-table versions-table">
      <thead>
        <tr>
          <th scope="col">Component</th>
          <th scope="col">Version</th>
          <th scope="col">Status</th>
          <th scope="col">Details</th>
        </tr>
      </thead>
      <tbody>
        <tr>
          <th scope="row" class="whitespace-nowrap font-medium text-[var(--ellmgate-text)]">Admin console</th>
          <td data-testid="console-version">
            {#if compatibility}
              <span class="font-mono tabular-nums text-[var(--ellmgate-text)]">{compatibility.adminConsole.version}</span>
            {:else if failed}
              <span class="text-[var(--ellmgate-text-secondary)]">Could not be loaded</span>
            {:else}
              <span class="skeleton inline-block h-4 w-14 align-middle"></span>
            {/if}
          </td>
          <td class="whitespace-nowrap text-[var(--ellmgate-text-secondary)]">
            {#if compatibility && !compatibility.adminConsole.comparable}
              <Badge variant="gray">Not comparable</Badge>
            {:else}
              Baseline
            {/if}
          </td>
          <td class="text-[var(--ellmgate-text-secondary)]">
            {#if compatibility}
              Sends policy contract <span class="font-mono tabular-nums text-[var(--ellmgate-text)]">{compatibility.adminConsole.engineContract}</span>,
              console contract <span class="font-mono tabular-nums text-[var(--ellmgate-text)]">{compatibility.adminConsole.consoleContract}</span>
            {/if}
          </td>
        </tr>
        {#if compatibility && compatibility.gateways.length > 0}
          {#each compatibility.gateways as gateway (gateway.instanceId)}
            {@const view = gatewayStatusView(gateway.status)}
            <tr data-testid="gateway-version">
              <th scope="row" class="font-normal">
                <span class="block font-medium text-[var(--ellmgate-text)]">Gateway</span>
                <span class="block max-w-[16rem] truncate font-mono text-xs text-[var(--ellmgate-text-secondary)]" title={gateway.instanceId}>{gateway.instanceId}</span>
              </th>
              <td><span class="font-mono tabular-nums text-[var(--ellmgate-text)]">{gateway.version}</span></td>
              <td><Badge variant={view.variant}>{view.label}</Badge></td>
              <td class="text-[var(--ellmgate-text-secondary)]">
                Reported <time datetime={gateway.lastSeenAt} title={formatDateTime(gateway.lastSeenAt)}>{formatRelativeTime(gateway.lastSeenAt, nowMs)}</time>
              </td>
            </tr>
          {/each}
        {:else if compatibility}
          <tr>
            <th scope="row" class="font-medium text-[var(--ellmgate-text)]">Gateways</th>
            <td colspan="3" class="text-[var(--ellmgate-text-secondary)]">No gateway has reported its version in the last 24 hours.</td>
          </tr>
        {/if}
      </tbody>
    </table>
  </div>

  {#if compatibility && compatibility.signals.length > 0}
    <details class="signals border-t border-[var(--ellmgate-border)]" bind:open={signalsOpen} data-testid="console-update-signals">
      <summary class="flex cursor-pointer items-center gap-2 px-5 py-3 text-sm text-[var(--ellmgate-text)]">
        <ChevronRight class="signals-chevron h-4 w-4 shrink-0 text-[var(--ellmgate-text-secondary)]" strokeWidth={1.75} aria-hidden="true" />
        <span class="font-medium">Reports this console does not recognise</span>
        <Badge variant="amber">{compatibility.signals.length}</Badge>
        <span class="text-xs text-[var(--ellmgate-text-secondary)]">Last 7 days</span>
      </summary>
      <div class="space-y-3 px-5 pb-4">
        <div class="overflow-x-auto rounded-lg border border-[var(--ellmgate-border)]">
          <table class="data-table versions-table">
            <thead>
              <tr>
                <th scope="col">App</th>
                <th scope="col">Client version</th>
                <th scope="col">What happened</th>
                <th scope="col" class="text-right">Times</th>
                <th scope="col">Last seen</th>
              </tr>
            </thead>
            <tbody>
              {#each compatibility.signals as signal, index (index)}
                <tr>
                  <td>{signal.agentType ? agentTypeBadge(signal.agentType).label : "Unknown"}</td>
                  <td class="font-mono tabular-nums">{signal.clientVersion ?? "Not reported"}</td>
                  <td>{signalReasonLabel(signal.reason)}</td>
                  <td class="text-right font-mono tabular-nums">{signal.seenCount}</td>
                  <td class="whitespace-nowrap">
                    <time datetime={signal.lastSeenAt} title={formatDateTime(signal.lastSeenAt)}>{formatRelativeTime(signal.lastSeenAt, nowMs)}</time>
                  </td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
        <p class="text-xs text-[var(--ellmgate-text-secondary)]">
          The console refuses content it cannot read and keeps only this note, never the content. Updating the console lets
          these devices report in full again.
        </p>
      </div>
    </details>
  {/if}
</section>

<style>
  .versions-table :global(th),
  .versions-table :global(td) {
    padding: 0.625rem 1.25rem;
    vertical-align: middle;
  }

  .versions-table :global(tbody th) {
    text-align: left;
    text-transform: none;
    letter-spacing: normal;
    font-size: 0.875rem;
  }

  .signals summary {
    list-style: none;
  }

  .signals summary::-webkit-details-marker {
    display: none;
  }

  .signals summary:hover {
    background: color-mix(in srgb, var(--ellmgate-text) 4%, transparent);
  }

  .signals :global(.signals-chevron) {
    transition: transform 0.15s ease;
  }

  .signals[open] :global(.signals-chevron) {
    transform: rotate(90deg);
  }

  @media (prefers-reduced-motion: reduce) {
    .signals :global(.signals-chevron) {
      transition: none;
    }
  }
</style>
