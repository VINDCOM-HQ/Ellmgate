<script lang="ts">
  import EmptyState from "#lib/components/EmptyState.svelte"
  import { ChevronRight, Gauge, Plus } from "@lucide/svelte"
  import { tokenLimitStatus, tokenLimitTargetLabel, tokenLimitTypeLabel, type TokenLimitTargetNames } from "#lib/token-limit-form.ts"
  import { formatCost, formatTokens } from "#lib/utils/usage-metrics.ts"
  import { USAGE_DOCS, USAGE_LIMITS_READ_ONLY } from "./usage-copy.ts"
  import type { TokenLimitRow } from "./usage-types.ts"

  let {
    canManage,
    limits,
    names,
  }: {
    canManage: boolean
    limits: readonly TokenLimitRow[]
    names: TokenLimitTargetNames
  } = $props()

  const STATUS_BADGE: Readonly<Record<string, string>> = {
    Active: "badge-green",
    Scheduled: "badge-blue",
    Ended: "badge-gray",
    Disabled: "badge-gray",
  }

  function caps(limit: TokenLimitRow): string {
    return [
      ...(limit.maxTokens ? [`${formatTokens(limit.maxTokens)} tokens`] : []),
      ...(limit.maxCostMicroCents ? [formatCost(limit.maxCostMicroCents)] : []),
    ].join(" · ")
  }
</script>

<div class="space-y-4" data-testid="usage-token-limits">
  <div class="flex flex-wrap items-center justify-between gap-3">
    <p class="text-sm text-[var(--ellmgate-text-secondary)]">
      Daily or monthly token and cost caps for everyone, a role or a department.
      <a href={USAGE_DOCS.tokenLimits} target="_blank" rel="noopener noreferrer" class="underline underline-offset-4 hover:text-[var(--ellmgate-text)]">How limits work</a>
    </p>
    {#if canManage}
      <a href="/usage/token-limits/new" class="btn-primary flex items-center gap-2"><Plus class="h-4 w-4" /> Add limit</a>
    {/if}
  </div>
  {#if !canManage}
    <p class="text-xs text-[var(--ellmgate-text-secondary)]">{USAGE_LIMITS_READ_ONLY}</p>
  {/if}

  <div class="card overflow-hidden">
    <div class="overflow-x-auto">
      <table class="data-table w-full text-left text-sm">
        <thead>
          <tr>
            <th class="px-4 py-3">Name</th>
            <th class="px-4 py-3">Applies to</th>
            <th class="px-4 py-3">Period</th>
            <th class="px-4 py-3">Cap</th>
            <th class="px-4 py-3">Status</th>
            <th class="px-4 py-3"><span class="sr-only">Open</span></th>
          </tr>
        </thead>
        <tbody>
          {#each limits as limit (limit.id)}
            {@const status = tokenLimitStatus(limit)}
            <tr class="text-[var(--ellmgate-text)]">
              <td class="px-4 py-2.5">
                <a href="/usage/token-limits/{encodeURIComponent(limit.id)}" class="font-medium hover:underline underline-offset-4">{limit.name}</a>
                <span class="block text-xs text-[var(--ellmgate-text-secondary)]">{tokenLimitTypeLabel(limit.limitType)}</span>
              </td>
              <td class="px-4 py-2.5">{tokenLimitTargetLabel(limit, names)}</td>
              <td class="px-4 py-2.5">{limit.period === "daily" ? "Daily" : "Monthly"}</td>
              <td class="px-4 py-2.5 font-mono text-xs tabular-nums">{caps(limit)}</td>
              <td class="px-4 py-2.5"><span class="badge {STATUS_BADGE[status] ?? 'badge-gray'}">{status}</span></td>
              <td class="px-4 py-2.5 text-right">
                <a href="/usage/token-limits/{encodeURIComponent(limit.id)}" class="icon-btn" tabindex="-1" aria-label="{canManage ? 'Edit' : 'View'} {limit.name}" title={canManage ? "Edit" : "View"}>
                  <ChevronRight class="h-4 w-4" />
                </a>
              </td>
            </tr>
          {:else}
            <EmptyState icon={Gauge} colspan={6} title="No token limits yet" message={canManage ? "Add a limit to cap tokens or cost for everyone, a role or a department." : "Nobody has set a token limit yet."} />
          {/each}
        </tbody>
      </table>
    </div>
  </div>
</div>
