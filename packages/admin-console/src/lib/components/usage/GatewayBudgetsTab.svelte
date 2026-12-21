<script lang="ts">
  import { ChevronRight, Plus, Wallet, X } from "@lucide/svelte"
  import EmptyState from "#lib/components/EmptyState.svelte"
  import FilterBar from "#lib/components/filters/FilterBar.svelte"
  import FilterMenu from "#lib/components/filters/FilterMenu.svelte"
  import FilterSearch from "#lib/components/filters/FilterSearch.svelte"
  import BudgetMeterBar from "./BudgetMeterBar.svelte"
  import { budgetScopeLabel, type BudgetScopeNames } from "#lib/gateway-budget-form.ts"
  import { budgetPeriodLabel, budgetRow, filterBudgetRows, type BudgetStatusFilter } from "#lib/gateway-budget-view.ts"
  import { USAGE_DOCS, USAGE_LIMITS_READ_ONLY } from "./usage-copy.ts"
  import type { GatewayBudgetPolicyRow } from "./usage-types.ts"

  let {
    canManage,
    policies,
    names,
    loading,
    integrationKeyId = null,
  }: {
    canManage: boolean
    policies: readonly GatewayBudgetPolicyRow[]
    names: BudgetScopeNames
    loading: boolean
    integrationKeyId?: string | null
  } = $props()

  let query = $state("")
  let status = $state<BudgetStatusFilter>("")
  let keyDismissed = $state(false)
  const activeKey = $derived(keyDismissed ? null : integrationKeyId)

  const statusOptions: ReadonlyArray<{ value: BudgetStatusFilter; label: string }> = [
    { value: "", label: "Any status" },
    { value: "attention", label: "Near or over" },
    { value: "active", label: "Enabled" },
    { value: "disabled", label: "Disabled" },
  ]

  const rows = $derived(policies.map((policy) => budgetRow(policy, budgetScopeLabel(policy, names))))
  const visible = $derived(filterBudgetRows(rows, { query, status, integrationKeyId: activeKey }))
  const activeCount = $derived((query.trim() ? 1 : 0) + (status ? 1 : 0) + (activeKey ? 1 : 0))
  const newHref = $derived(activeKey ? `/usage/gateway-budgets/new?integrationKeyId=${encodeURIComponent(activeKey)}` : "/usage/gateway-budgets/new")

  function clearFilters() {
    query = ""
    status = ""
    clearKeyFilter()
  }

  function clearKeyFilter() {
    keyDismissed = true
  }
</script>

<div class="space-y-4" data-testid="usage-gateway-budgets">
  <div class="flex flex-wrap items-center justify-between gap-3">
    <p class="text-sm text-[var(--ellmgate-text-secondary)]">
      Request, token and cost caps the gateway enforces for every caller.
      <a href={USAGE_DOCS.gatewayBudgets} target="_blank" rel="noopener noreferrer" class="underline underline-offset-4 hover:text-[var(--ellmgate-text)]">How budgets work</a>
    </p>
    {#if canManage}
      <a href={newHref} class="btn-primary flex items-center gap-2"><Plus class="h-4 w-4" /> Add budget</a>
    {/if}
  </div>
  {#if !canManage}
    <p class="text-xs text-[var(--ellmgate-text-secondary)]">{USAGE_LIMITS_READ_ONLY}</p>
  {/if}

  <FilterBar shown={visible.length} total={rows.length} noun={{ one: "budget", many: "budgets" }} {activeCount} onClear={clearFilters}>
    {#snippet search()}
      <FilterSearch bind:value={query} placeholder="Search who or which model" label="Search budgets" />
    {/snippet}
    {#snippet filters()}
      <FilterMenu label="Status" bind:value={status} options={statusOptions} defaultValue="" />
      {#if activeKey}
        <span class="budget-key-chip">
          Key: {names.keys.get(activeKey) ?? activeKey}
          <button type="button" class="budget-key-chip-clear" aria-label="Show budgets for every caller" title="Show budgets for every caller" onclick={clearKeyFilter}>
            <X class="h-3.5 w-3.5" />
          </button>
        </span>
      {/if}
    {/snippet}
  </FilterBar>

  {#if loading}
    <div class="card divide-y divide-[var(--ellmgate-border)]" aria-busy="true">
      {#each [0, 1, 2] as row (row)}
        <div class="flex items-center gap-4 px-5 py-4">
          <div class="skeleton h-3.5 w-48"></div>
          <div class="skeleton h-2 flex-1"></div>
        </div>
      {/each}
    </div>
  {:else if visible.length === 0}
    <div class="card">
      <EmptyState
        icon={Wallet}
        title={rows.length > 0 ? "No budgets match these filters" : "No gateway budgets yet"}
        message={rows.length > 0 ? "Change or clear the filters to see more budgets." : canManage ? "Add a budget to cap requests, tokens or cost." : "Nobody has set a budget yet."}
      />
    </div>
  {:else}
    <section class="card overflow-hidden" aria-label="Gateway budgets">
      <div class="budget-row budget-row-head" aria-hidden="true">
        <span>Applies to</span>
        <span>Used this period</span>
        <span>Enforcement</span>
        <span>Status</span>
        <span></span>
      </div>
      <ul class="divide-y divide-[var(--ellmgate-border)]">
        {#each visible as row (row.policy.id)}
          <li>
            <a href="/usage/gateway-budgets/{encodeURIComponent(row.policy.id)}" class="budget-row" aria-label="Open budget for {row.scope}">
              <span class="min-w-0">
                <span class="block truncate font-medium text-[var(--ellmgate-text)]">{row.scope}</span>
                <span class="block truncate text-xs text-[var(--ellmgate-text-secondary)]">
                  {budgetPeriodLabel(row.policy.periodType)}{row.modelScope ? ` · ${row.modelScope}` : " · all models"}
                </span>
              </span>
              <span class="budget-row-meters">
                {#each row.meters as meter (meter.kind)}
                  <BudgetMeterBar {meter} compact />
                {/each}
              </span>
              <span class="budget-row-enforcement">
                <span class="badge {row.policy.hardLimitEnabled ? 'badge-blue' : 'badge-gray'}">{row.policy.hardLimitEnabled ? "Hard" : "Soft"}</span>
              </span>
              <span class="budget-row-status" data-testid="usage-gateway-budget-status">
                <span class="badge badge-{row.status.tone}" title={row.status.detail ?? undefined}>
                  <span class="status-dot" data-tone={row.status.tone === "gray" ? undefined : row.status.tone} aria-hidden="true"></span>
                  {row.status.label}
                </span>
              </span>
              <span class="budget-row-chevron" aria-hidden="true"><ChevronRight class="h-4 w-4 text-[var(--ellmgate-text-secondary)]" strokeWidth={2} /></span>
            </a>
          </li>
        {/each}
      </ul>
    </section>
  {/if}
</div>

<style>
  .budget-row {
    display: grid;
    grid-template-columns: minmax(0, 1.6fr) minmax(0, 2fr) 6rem 9.5rem 1rem;
    align-items: center;
    gap: 1.25rem;
    padding: 0.875rem 1.25rem;
    text-decoration: none;
    color: inherit;
    transition: background-color 0.15s ease;
  }

  a.budget-row:hover {
    background: color-mix(in srgb, var(--ellmgate-primary) 5%, transparent);
  }

  a.budget-row:focus-visible {
    outline: 2px solid var(--focus-ring-color);
    outline-offset: -2px;
  }

  .budget-row-head {
    padding-block: 0.625rem;
    border-bottom: 1px solid var(--ellmgate-border);
    background: color-mix(in srgb, var(--ellmgate-background) 55%, var(--ellmgate-surface));
    font-size: 0.6875rem;
    font-weight: 600;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--ellmgate-text-secondary);
  }

  .budget-row-meters {
    display: grid;
    gap: 0.5rem;
    min-width: 0;
  }

  .budget-key-chip {
    display: inline-flex;
    align-items: center;
    gap: 0.375rem;
    height: 2.25rem;
    padding-inline: 0.75rem 0.375rem;
    border: 1px solid color-mix(in srgb, var(--ellmgate-primary) 35%, var(--ellmgate-border));
    border-radius: 999px;
    background: color-mix(in srgb, var(--ellmgate-primary) 8%, var(--ellmgate-surface));
    font-size: 0.8125rem;
    color: var(--ellmgate-text);
  }

  .budget-key-chip-clear {
    display: inline-flex;
    padding: 0.25rem;
    border-radius: 999px;
    color: var(--ellmgate-text-secondary);
  }

  .budget-key-chip-clear:hover {
    color: var(--ellmgate-text);
    background: color-mix(in srgb, var(--ellmgate-text) 8%, transparent);
  }

  @media (max-width: 900px) {
    .budget-row {
      grid-template-columns: minmax(0, 1fr) auto;
      gap: 0.75rem;
    }

    .budget-row-head {
      display: none;
    }

    .budget-row-meters {
      grid-column: 1 / -1;
      grid-row: 2;
    }

    .budget-row-enforcement {
      display: none;
    }

    .budget-row-chevron {
      display: none;
    }
  }
</style>
