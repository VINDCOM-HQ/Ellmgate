<script lang="ts">
  import { allPages } from "#lib/console-pages.ts"
  import { readData } from "#lib/console-read.ts"
  import ChargebackOnlyCard from "#lib/components/usage/ChargebackOnlyCard.svelte"
  import TokenLimitsTab from "#lib/components/usage/TokenLimitsTab.svelte"
  import GatewayBudgetsTab from "#lib/components/usage/GatewayBudgetsTab.svelte"
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { fetchReservationHealth } from "#lib/components/usage/reservation-report.ts"
  import UsageHelpSheet from "#lib/components/usage/UsageHelpSheet.svelte"
  import ReservationHealthCard from "#lib/components/usage/ReservationHealthCard.svelte"
  import UsagePersonaNote from "#lib/components/usage/UsagePersonaNote.svelte"
  import PageHeader from "#lib/components/PageHeader.svelte"
  import { z } from "zod"
  import type {
    DepartmentRow,
    GatewayBudgetPolicyRow,
    GovernanceData,
    IntegrationKeyOption,
    ReservationHealth,
    RoleRow,
    TokenLimitRow,
    UserRow,
  } from "#lib/components/usage/usage-types.ts"
  import {
    DepartmentRowSchema,
    GatewayBudgetPolicyRowSchema,
    RoleRowSchema,
    TokenLimitRowSchema,
    UserRowSchema,
  } from "#lib/components/usage/usage-types.ts"
  import { createLatestRequest } from "#lib/utils/latest-request.ts"
  import type { BudgetScopeNames } from "#lib/gateway-budget-form.ts"
  import {
    canViewUsageAnalytics,
    GATEWAY_BUDGET_READ_PERMISSIONS,
    holdsAny,
    RESERVATION_HEALTH_PERMISSIONS,
  } from "#lib/access-permissions.ts"
  import { onMount, untrack } from "svelte"
  import { page } from "$app/state"
  import { goto } from "$app/navigation"
  import { BarChart3, Gauge, DollarSign, Zap, CircleHelp, Timer, AlertTriangle } from "@lucide/svelte"
  import EmptyState from "#lib/components/EmptyState.svelte"
  import FilterBar from "#lib/components/filters/FilterBar.svelte"
  import FilterMenu from "#lib/components/filters/FilterMenu.svelte"
  import Tabs from "#lib/components/Tabs.svelte"
  import UsageBarChart from "#lib/components/UsageBarChart.svelte"
  import { addToast } from "#lib/stores/toast.svelte.ts"
  import {
    formatCost,
    formatTokens,
    formatUsageDate,
    parseUsageApiPayload,
    parseUsageDailyRows,
    resolveUsageApiGroupBy,
    totalTokensFromRow,
    totalTokensFromUsageTotal,
    usageReportOf,
    usageTableColumnCount,
    type UsageBreakdownRow,
    type UsageDayRow,
    type UsageGroupBy,
  } from "#lib/utils/usage-metrics.ts"
  import {
    dashboardUsageRange,
    defaultUsageDateRange,
    dashboardUsageViewLabel,
    type DashboardUsageChartType,
    type DashboardUsageView,
  } from "#lib/utils/usage-chart.ts"
  import {
    formatErrorRatePercent,
    formatLatencyMs,
    type UsageHealthSummary,
  } from "#lib/utils/usage-health-metrics.ts"


  type UsageTab = "analytics" | "limits" | "gateway-budgets"
  let activeTab = $state<UsageTab>("analytics")
  let gatewayBudgetPolicies = $state<GatewayBudgetPolicyRow[]>([])
  let budgetsLoading = $state(true)
  let integrationKeyOptions = $state<IntegrationKeyOption[]>([])
  let budgetKeyFilter = $state<string | null>(null)
  let usageData = $state<UsageBreakdownRow[]>([])
  let activeModelCount = $state(0)
  let usageTotals = $state<UsageBreakdownRow>({
    inputTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costMicroCents: 0,
    requestCount: 0,
  })
  let limits = $state<TokenLimitRow[]>([])
  let roles = $state<RoleRow[]>([])
  let departments = $state<DepartmentRow[]>([])
  let governance = $state<GovernanceData | null>(null)
  let reservationHealth = $state<ReservationHealth[] | null>(null)
  let usersById = $state<Map<string, UserRow>>(new Map())
  const GROUP_BY_OPTIONS: ReadonlyArray<{ value: UsageGroupBy; label: string }> = [
    { value: "day", label: "Day" },
    { value: "model", label: "Model" },
    { value: "user", label: "User" },
    { value: "agent", label: "Agent" },
    { value: "department", label: "Department" },
    { value: "persona", label: "Persona" },
  ]

  let groupBy = $state<UsageGroupBy>("day")
  let usageGroupBy = $state<UsageGroupBy>("day")
  let loading = $state(true)
  let usageError = $state(false)
  let chartError = $state(false)
  const usageRequests = createLatestRequest()
  const chartRequests = createLatestRequest()
  let showHelp = $state(false)
  let usageHealth = $state<UsageHealthSummary | null>(null)
  let usageChartView = $state<DashboardUsageView>("day")
  let usageChartType = $state<DashboardUsageChartType>("bar")
  let usageChartRows = $state<UsageDayRow[]>([])
  let chartLoading = $state(false)
  let chartPeriodTokens = $state<number | null>(null)
  let chartPeriodCost = $state<number | null>(null)
  let chartPeriodRequests = $state<number | null>(null)

  const usageChartRange = $derived(dashboardUsageRange(usageChartView))

  const defaultRange = defaultUsageDateRange()
  let fromDate = $state(defaultRange.from)
  let toDate = $state(defaultRange.to)

  async function fetchGovernance(from: string, to: string, signal: AbortSignal) {
    try {
      const res = await consoleFetch(`/api/v1/usage/governance?from=${from}&to=${to}`, { signal })
      if (res.ok) {
        const json = await res.json()
        return json.data ?? null
      }
    } catch {}
    return null
  }

  async function exportChargeback() {
    const res = await consoleFetch(`/api/v1/chargeback-exports?from=${fromDate}&to=${toDate}`, {
      headers: { Accept: "text/csv, application/json" },
    })
    if (!res.ok) {
      addToast("Chargeback export failed.", "error")
      return
    }
    const blob = await res.blob()
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement("a")
    anchor.href = url
    anchor.download = `chargeback-${fromDate}-${toDate}.csv`
    anchor.click()
    URL.revokeObjectURL(url)
  }

  async function fetchUsageHealth(from: string, to: string, signal: AbortSignal) {
    try {
      const res = await consoleFetch(`/api/v1/usage/health?from=${from}&to=${to}`, { signal })
      if (res.ok) {
        const json = await res.json()
        return json.data ?? null
      }
    } catch {
      return null
    }
    return null
  }

  async function fetchUsage() {
    const requestedGroupBy = groupBy
    const apiGroupBy = resolveUsageApiGroupBy(requestedGroupBy)
    const from = fromDate
    const to = toDate
    loading = true
    usageError = false
    governance = null
    reservationHealth = null
    usageHealth = null
    usageData = []
    const result = await usageRequests.run(async (signal) => {
      const res = await consoleFetch(`/api/v1/usage?from=${from}&to=${to}&groupBy=${apiGroupBy}`, { signal })
      if (!res.ok) throw new Error("Usage unavailable")
      const payload = parseUsageApiPayload(await res.json())
      const [nextGovernance, nextHealth, reservations] = await Promise.all([
        fetchGovernance(from, to, signal), fetchUsageHealth(from, to, signal),
        canViewReservationHealth ? fetchReservationHealth(signal) : Promise.resolve(null),
      ])
      return { payload, nextGovernance, nextHealth, reservations }
    })
    if (result.status === "superseded") return
    loading = false
    usageError = result.status === "error"
    if (result.status !== "success") return
    usageData = result.value.payload.rows
    usageTotals = result.value.payload.total
    activeModelCount = result.value.payload.activeModelCount
    usageGroupBy = apiGroupBy
    governance = result.value.nextGovernance
    usageHealth = result.value.nextHealth
    reservationHealth = result.value.reservations
  }

  async function fetchUsers() {
    try {
      const res = await allPages("/api/v1/users")
      if (res.ok) {
        const rows = (await readData(res, UserRowSchema.array())) ?? []
        usersById = new Map(rows.map((user) => [user.id, user]))
      }
    } catch { }
  }

  async function readRows<T>(response: Response, schema: z.ZodType<T>): Promise<T[]> {
    return response.ok ? ((await readData(response, schema.array())) ?? []) : []
  }

  async function fetchLimits() {
    try {
      limits = await readRows(await consoleFetch("/api/v1/token-limits"), TokenLimitRowSchema)
    } catch { }
  }

  async function fetchRoles() {
    try {
      roles = await readRows(await consoleFetch("/api/v1/roles"), RoleRowSchema)
    } catch { }
  }

  async function fetchGatewayBudgetPolicies() {
    budgetsLoading = true
    try {
      gatewayBudgetPolicies = await readRows(await consoleFetch("/api/v1/gateway-budget-policies"), GatewayBudgetPolicyRowSchema)
    } catch {
    } finally {
      budgetsLoading = false
    }
  }

  async function fetchIntegrationKeyOptions() {
    try {
      const rows = await readRows(await allPages("/api/v1/integration-access-keys"), z.object({ id: z.string(), label: z.string().nullish() }))
      integrationKeyOptions = rows.map((row) => ({ id: row.id, label: row.label ?? row.id }))
    } catch { }
  }

  async function loadStaticData() {
    await Promise.all([
      fetchLimits(),
      ...(permissionFlags.manage_usage ? [fetchRoles(), fetchUsers(), fetchIntegrationKeyOptions()] : []),
      fetchDepartments(),
      ...(canViewGatewayBudgets ? [fetchGatewayBudgetPolicies()] : []),
    ])
  }

  async function fetchDepartments() {
    try {
      departments = await readRows(await consoleFetch("/api/v1/departments"), DepartmentRowSchema)
    } catch { }
  }

  let analyticsReady = $state(false)
  const permissionFlags = $derived((page.data.permissionFlags ?? {}) as Record<string, boolean>)
  const canViewUsage = $derived(canViewUsageAnalytics(permissionFlags))
  const canViewGatewayBudgets = $derived(holdsAny(permissionFlags, GATEWAY_BUDGET_READ_PERMISSIONS))
  const canViewReservationHealth = $derived(holdsAny(permissionFlags, RESERVATION_HEALTH_PERMISSIONS))

  const canManageLimits = $derived(permissionFlags.manage_usage === true)
  const usageTabs = $derived<Array<{ id: UsageTab; label: string }>>([
    { id: "analytics", label: "Analytics" },
    { id: "limits", label: "Token limits" },
    ...(canViewGatewayBudgets ? [{ id: "gateway-budgets" as const, label: "Gateway budgets" }] : []),
  ])
  const limitNames = $derived({
    roles: new Map(roles.map((role) => [role.id, role.name])),
    departments: new Map(departments.map((department) => [department.id, department.name])),
  })
  const budgetNames = $derived<BudgetScopeNames>({
    users: new Map([...usersById.values()].map((user) => [user.id, user.displayName || user.email])),
    roles: limitNames.roles,
    departments: limitNames.departments,
    keys: new Map(integrationKeyOptions.map((key) => [key.id, key.label])),
  })

  function requestedTab(value: string | null): UsageTab {
    if (value === "limits") return "limits"
    if (value === "gateway-budgets" && canViewGatewayBudgets) return "gateway-budgets"
    return "analytics"
  }

  let tabSynced = $state(false)
  function showTabInAddress(tab: UsageTab) {
    const url = new URL(window.location.href)
    if (tab === "analytics") url.searchParams.delete("tab")
    else url.searchParams.set("tab", tab)
    if (tab !== "gateway-budgets") url.searchParams.delete("integrationKeyId")
    if (url.search !== window.location.search) void goto(url, { replace: true, shallow: true, state: page.state })
  }

  $effect(() => {
    const tab = activeTab
    if (!tabSynced) return
    untrack(() => showTabInAddress(tab))
  })

  onMount(async () => {
    activeTab = requestedTab(page.url.searchParams.get("tab"))
    budgetKeyFilter = page.url.searchParams.get("integrationKeyId")
    tabSynced = true
    if (!canViewUsage) return
    await loadStaticData()
    analyticsReady = true
  })

  $effect(() => {
    if (!analyticsReady) return
    fromDate
    toDate
    groupBy
    void fetchUsage()
    return () => usageRequests.cancel()
  })

  async function fetchUsageChartRange(from: string, to: string, signal: AbortSignal): Promise<{
    rows: UsageDayRow[]
    totalTokens: number
    totalCost: number
    requestCount: number
  } | null> {
    try {
      const res = await consoleFetch(`/api/v1/usage?from=${from}&to=${to}&groupBy=day`, { signal })
      if (!res.ok) return null
      const report = await res.json()
      const { total } = parseUsageApiPayload(report)
      return {
        rows: parseUsageDailyRows(usageReportOf(report).rows),
        totalTokens: totalTokensFromUsageTotal(total),
        totalCost: total.costMicroCents,
        requestCount: total.requestCount,
      }
    } catch {
      return null
    }
  }

  async function loadUsageChart(): Promise<void> {
    const { from, to } = dashboardUsageRange(usageChartView)
    chartLoading = true
    chartError = false
    usageChartRows = []
    chartPeriodTokens = null
    chartPeriodCost = null
    chartPeriodRequests = null
    const result = await chartRequests.run(async (signal) => {
      const usage = await fetchUsageChartRange(from, to, signal)
      if (!usage) throw new Error("Usage unavailable")
      return usage
    })
    if (result.status === "superseded") return
    chartLoading = false
    chartError = result.status === "error"
    if (result.status !== "success") return
    const usage = result.value
    usageChartRows = usage.rows
    chartPeriodTokens = usage.totalTokens
    chartPeriodCost = usage.totalCost
    chartPeriodRequests = usage.requestCount
  }

  function setUsageChartView(view: DashboardUsageView): void {
    usageChartView = view
  }

  $effect(() => {
    if (!analyticsReady || activeTab !== "analytics") return
    usageChartView
    void loadUsageChart()
    return () => chartRequests.cancel()
  })

  function userLabel(userId: string | undefined): string {
    if (!userId) return "—"
    const user = usersById.get(userId)
    if (!user) return userId
    return user.displayName || user.email || userId
  }

  function dimensionLabel(value: string | undefined): string {
    return value && value.length > 0 ? value : "—"
  }

  const tableColumnCount = $derived(usageTableColumnCount(usageGroupBy))

  function totalTokens(row: UsageBreakdownRow): number {
    return totalTokensFromRow(row)
  }

</script>

<svelte:head>
  <title>Usage & Limits - {page.data.branding?.appName ?? "Admin Console"}</title>
</svelte:head>

<div class="space-y-6">
  <PageHeader title="Usage & Limits" description="Token use and cost, and the limits the gateway enforces.">
    {#snippet actions()}
      <button class="icon-btn" onclick={() => { showHelp = true }} aria-label="Help" title="About usage and limits">
        <CircleHelp class="h-4 w-4" />
      </button>
    {/snippet}
  </PageHeader>

  {#if !canViewUsage}
    <ChargebackOnlyCard bind:fromDate bind:toDate {exportChargeback} />
  {:else}
  <Tabs bind:value={activeTab} tabs={usageTabs}>
    {#snippet children(tab)}
      {#if tab === "analytics"}
        <FilterBar>
          {#snippet filters()}
            <div class="flex items-center gap-1.5">
              <label for="usage-from" class="text-xs font-medium text-[var(--ellmgate-text-secondary)]">From (UTC)</label>
              <input id="usage-from" type="date" bind:value={fromDate} class="input-field h-9 w-auto py-0" />
            </div>
            <div class="flex items-center gap-1.5">
              <label for="usage-to" class="text-xs font-medium text-[var(--ellmgate-text-secondary)]">To (UTC)</label>
              <input id="usage-to" type="date" bind:value={toDate} class="input-field h-9 w-auto py-0" />
            </div>
            <FilterMenu label="Group by" bind:value={groupBy} options={GROUP_BY_OPTIONS} defaultValue="day" clearable={false} prefix={false} />
          {/snippet}
          {#snippet sort()}
            {#if permissionFlags.export_chargeback || permissionFlags.manage_departments}
              <button type="button" onclick={exportChargeback} class="btn-ghost h-9 py-0">Export chargeback CSV</button>
            {/if}
            <button type="button" onclick={fetchUsage} class="btn-primary h-9 py-0">Apply</button>
          {/snippet}
        </FilterBar>

        {#if loading}
          <p role="status" class="mt-4 text-sm text-[var(--ellmgate-text-secondary)]">Loading the selected range…</p>
        {:else if usageError}
          <p role="alert" class="mt-4 text-sm text-[var(--ellmgate-text-secondary)]">Usage is unavailable for this range. Retry with Apply.</p>
        {/if}

        {#if governance}
          <div class="grid grid-cols-1 lg:grid-cols-3 gap-4 mt-6">
            <div class="card p-4">
              <p class="mb-1 text-xs font-medium text-[var(--ellmgate-text-secondary)]" title="Known cost of usage with no department">Cost with no department</p>
              <p class="text-xl font-bold text-[var(--ellmgate-text)]">{formatCost(governance.unassignedCostMicroCents)}</p>
            </div>
            <div class="card p-4">
              <p class="mb-2 text-xs font-medium text-[var(--ellmgate-text-secondary)]">Top departments by cost</p>
              {#each governance.topDepartments as dept (dept.departmentId)}
                <p class="flex justify-between text-sm"><span>{dept.departmentName}</span><span class="font-mono tabular-nums">{formatCost(dept.costMicroCents)}</span></p>
              {:else}
                <p class="text-sm text-[var(--ellmgate-text-secondary)]">No department usage</p>
              {/each}
            </div>
            <div class="card p-4">
              <p class="mb-2 text-xs font-medium text-[var(--ellmgate-text-secondary)]" title="Active department limits at 80% or more of their cap">Department limits near or over</p>
              {#each governance.departmentsNearLimit as item (item.departmentId + item.limitName)}
                <p class="flex items-center gap-2 text-sm">
                  <span class="status-dot" data-tone={item.exceeded ? "red" : "amber"} aria-hidden="true"></span>
                  <span class="flex-1">{item.limitName}</span>
                  <span class="font-mono tabular-nums">{item.percentUsed}%</span>
                  <span class="sr-only">{item.exceeded ? "over" : "near"}</span>
                </p>
              {:else}
                <p class="text-sm text-[var(--ellmgate-text-secondary)]">None near a limit</p>
              {/each}
            </div>
          </div>
        {/if}

        {#if reservationHealth}
          <ReservationHealthCard reservations={reservationHealth} />
        {/if}

        <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mt-6">
          <div class="card p-4">
            <div class="flex items-center gap-2 mb-1">
              <Zap class="h-4 w-4 text-[var(--ellmgate-text-secondary)]" />
              <p class="text-xs font-medium text-[var(--ellmgate-text-secondary)]">Total tokens</p>
            </div>
            <p class="text-2xl font-bold text-[var(--ellmgate-text)]">{loading || usageError ? "—" : formatTokens(totalTokensFromUsageTotal(usageTotals))}</p>
          </div>
          <div class="card p-4">
            <div class="flex items-center gap-2 mb-1">
              <DollarSign class="h-4 w-4 text-[var(--ellmgate-text-secondary)]" />
              <p class="text-xs font-medium text-[var(--ellmgate-text-secondary)]">Known cost (USD)</p>
            </div>
            <p class="text-2xl font-bold text-[var(--ellmgate-text)]">{loading || usageError ? "—" : formatCost(usageTotals.costMicroCents)}</p>
            {#if !loading && !usageError}
              <p class="text-xs text-[var(--ellmgate-text-secondary)]" title="Unpriced requests are left out of the cost. Estimated requests use estimated token counts.">
                {usageTotals.unpricedRequestCount ?? 0} unpriced · {usageTotals.estimatedRequestCount ?? 0} estimated
              </p>
            {/if}
          </div>
          <div class="card p-4">
            <div class="flex items-center gap-2 mb-1">
              <BarChart3 class="h-4 w-4 text-[var(--ellmgate-text-secondary)]" />
              <p class="text-xs font-medium text-[var(--ellmgate-text-secondary)]">Requests</p>
            </div>
            <p class="text-2xl font-bold text-[var(--ellmgate-text)]">{loading || usageError ? "—" : usageTotals.requestCount.toLocaleString()}</p>
          </div>
          <div class="card p-4">
            <div class="flex items-center gap-2 mb-1">
              <Gauge class="h-4 w-4 text-[var(--ellmgate-text-secondary)]" />
              <p class="text-xs font-medium text-[var(--ellmgate-text-secondary)]">Active models</p>
            </div>
            <p class="text-2xl font-bold text-[var(--ellmgate-text)]">{loading || usageError ? "—" : activeModelCount.toLocaleString()}</p>
          </div>
        </div>

        {#if usageHealth}
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-4 mt-4">
            <div class="card p-4">
              <div class="flex items-center gap-2 mb-1">
                <Timer class="h-4 w-4 text-[var(--ellmgate-text-secondary)]" />
                <p class="text-xs font-medium text-[var(--ellmgate-text-secondary)]">Avg latency</p>
              </div>
              <p class="text-2xl font-bold text-[var(--ellmgate-text)]">{formatLatencyMs(usageHealth.avgLatencyMs)}</p>
              <p class="mt-1 text-xs text-[var(--ellmgate-text-secondary)]">Events with a recorded duration</p>
            </div>
            <div class="card p-4">
              <div class="flex items-center gap-2 mb-1">
                <AlertTriangle class="h-4 w-4 text-[var(--ellmgate-text-secondary)]" />
                <p class="text-xs font-medium text-[var(--ellmgate-text-secondary)]">Gateway error rate</p>
              </div>
              <p class="text-2xl font-bold text-[var(--ellmgate-text)]">{formatErrorRatePercent(usageHealth.errorRatePercent)}</p>
              <p class="mt-1 text-xs text-[var(--ellmgate-text-secondary)]">
                {usageHealth.gatewayChat.errors} of {usageHealth.gatewayChat.total} chats failed · {usageHealth.gatewayChat.cancelled} cancelled · {usageHealth.gatewayChat.policyDenied ?? 0} policy denied · {usageHealth.gatewayChat.quotaExceeded ?? 0} quota denied
              </p>
              {#if usageHealth.complete === false}<p role="status" class="text-xs text-[var(--ellmgate-text-secondary)]">Error rate unavailable: outcome coverage is incomplete.</p>{/if}
              {#if usageHealth.export?.configured}<p class="text-xs text-[var(--ellmgate-text-secondary)]">Collector export: {usageHealth.export.failures ?? 0} failed · {usageHealth.export.dropped ?? 0} spans dropped · {usageHealth.export.configurationFailures ?? 0} config failures</p>{/if}
              {#if usageHealth.siem && (usageHealth.siem.pending > 0 || usageHealth.siem.retentionLost > 0)}<p class="text-xs text-[var(--ellmgate-text-secondary)]" title="Pending exports remain subject to source retention.">SIEM export: {usageHealth.siem.pending} pending · {usageHealth.siem.retentionLost} expired before delivery</p>{/if}
            </div>
          </div>
        {/if}

        <div class="card mt-6 overflow-hidden">
          <div class="flex flex-wrap items-center justify-between gap-4 p-4 pb-0">
            <div>
              <h2 class="text-sm font-semibold text-[var(--ellmgate-text)]">Token usage</h2>
              <p class="text-xs text-[var(--ellmgate-text-secondary)] mt-0.5">
                {dashboardUsageViewLabel(usageChartView)}
                {#if chartPeriodTokens !== null && !chartLoading}
                  · {formatTokens(chartPeriodTokens)} total · {formatCost(chartPeriodCost ?? 0)} known cost
                  · {chartPeriodRequests?.toLocaleString() ?? 0} requests
                {/if}
              </p>
            </div>
            <div class="flex flex-wrap items-center justify-end gap-2 shrink-0">
              <div class="inline-flex rounded-lg border border-[var(--ellmgate-border)] p-0.5 bg-[var(--ellmgate-background)]">
                <button
                  type="button"
                  class="px-2.5 py-1 text-xs font-medium rounded-md transition-colors {usageChartType === 'bar' ? 'bg-[var(--ellmgate-surface)] text-[var(--ellmgate-text)] shadow-sm' : 'text-[var(--ellmgate-text-secondary)] hover:text-[var(--ellmgate-text)]'}"
                  aria-pressed={usageChartType === "bar"}
                  onclick={() => { usageChartType = "bar" }}
                >
                  Bar
                </button>
                <button
                  type="button"
                  class="px-2.5 py-1 text-xs font-medium rounded-md transition-colors {usageChartType === 'line' ? 'bg-[var(--ellmgate-surface)] text-[var(--ellmgate-text)] shadow-sm' : 'text-[var(--ellmgate-text-secondary)] hover:text-[var(--ellmgate-text)]'}"
                  aria-pressed={usageChartType === "line"}
                  onclick={() => { usageChartType = "line" }}
                >
                  Line
                </button>
                <button
                  type="button"
                  class="px-2.5 py-1 text-xs font-medium rounded-md transition-colors {usageChartType === 'pie' ? 'bg-[var(--ellmgate-surface)] text-[var(--ellmgate-text)] shadow-sm' : 'text-[var(--ellmgate-text-secondary)] hover:text-[var(--ellmgate-text)]'}"
                  aria-pressed={usageChartType === "pie"}
                  onclick={() => { usageChartType = "pie" }}
                >
                  Pie
                </button>
              </div>
              <div class="inline-flex rounded-lg border border-[var(--ellmgate-border)] p-0.5 bg-[var(--ellmgate-background)]">
                <button
                  type="button"
                  class="px-2.5 py-1 text-xs font-medium rounded-md transition-colors {usageChartView === 'day' ? 'bg-[var(--ellmgate-surface)] text-[var(--ellmgate-text)] shadow-sm' : 'text-[var(--ellmgate-text-secondary)] hover:text-[var(--ellmgate-text)]'}"
                  aria-pressed={usageChartView === "day"}
                  onclick={() => setUsageChartView("day")}
                >
                  Day
                </button>
                <button
                  type="button"
                  class="px-2.5 py-1 text-xs font-medium rounded-md transition-colors {usageChartView === 'month' ? 'bg-[var(--ellmgate-surface)] text-[var(--ellmgate-text)] shadow-sm' : 'text-[var(--ellmgate-text-secondary)] hover:text-[var(--ellmgate-text)]'}"
                  aria-pressed={usageChartView === "month"}
                  onclick={() => setUsageChartView("month")}
                >
                  Month
                </button>
                <button
                  type="button"
                  class="px-2.5 py-1 text-xs font-medium rounded-md transition-colors {usageChartView === 'year' ? 'bg-[var(--ellmgate-surface)] text-[var(--ellmgate-text)] shadow-sm' : 'text-[var(--ellmgate-text-secondary)] hover:text-[var(--ellmgate-text)]'}"
                  aria-pressed={usageChartView === "year"}
                  onclick={() => setUsageChartView("year")}
                >
                  Year
                </button>
              </div>
            </div>
          </div>
          <div class="p-4 pt-3">
            {#if chartError}<p role="alert" class="text-sm text-[var(--ellmgate-text-secondary)]">Chart unavailable. Select a range to retry.</p>{:else}
            <UsageBarChart
              rows={usageChartRows}
              from={usageChartRange.from}
              to={usageChartRange.to}
              view={usageChartView}
              chartType={usageChartType}
              loading={chartLoading}
            />
            {/if}
          </div>
        </div>

        <div class="card overflow-hidden mt-6">
          <div class="overflow-x-auto">
            <table class="data-table w-full text-left text-sm">
              <thead>
                <tr>
                  {#if usageGroupBy === "day" || usageGroupBy === "day_model"}<th class="px-4 py-3">Date</th>{/if}
                  {#if usageGroupBy === "day_model" || usageGroupBy === "model"}
                    <th class="px-4 py-3">Model</th>
                    <th class="px-4 py-3">Provider</th>
                  {/if}
                  {#if usageGroupBy === "user"}<th class="px-4 py-3">User</th>{/if}
                  {#if usageGroupBy === "agent"}<th class="px-4 py-3">Agent</th>{/if}
                  {#if usageGroupBy === "department"}<th class="px-4 py-3">Department</th><th class="px-4 py-3">Cost centre</th>{/if}
                  {#if usageGroupBy === "persona"}<th class="px-4 py-3">Persona</th>{/if}
                  <th class="px-4 py-3">Input</th>
                  <th class="px-4 py-3">Output</th>
                  <th class="px-4 py-3">Reasoning</th>
                  <th class="px-4 py-3">Cache read</th>
                  <th class="px-4 py-3">Cache write</th>
                  <th class="px-4 py-3">Cost</th>
                  <th class="px-4 py-3">Requests</th>
                </tr>
              </thead>
              <tbody>
                {#each usageData as row}
                  <tr class="text-[var(--ellmgate-text)]">
                    {#if usageGroupBy === "day" || usageGroupBy === "day_model"}
                      <td class="px-4 py-2">
                        <span class="font-medium">{row.date ? formatUsageDate(row.date) : "—"}</span>
                        {#if row.date}
                          <span class="block font-mono text-xs text-[var(--ellmgate-text-secondary)]">{row.date}</span>
                        {/if}
                      </td>
                    {/if}
                    {#if usageGroupBy === "day_model" || usageGroupBy === "model"}
                      <td class="px-4 py-2 font-medium">{dimensionLabel(row.model)}</td>
                      <td class="px-4 py-2">{dimensionLabel(row.provider)}</td>
                    {/if}
                    {#if usageGroupBy === "user"}
                      <td class="px-4 py-2">
                        <span class="font-medium">{userLabel(row.userId)}</span>
                        {#if row.userId}
                          <span class="block font-mono text-xs text-[var(--ellmgate-text-secondary)]">{row.userId}</span>
                        {/if}
                      </td>
                    {/if}
                    {#if usageGroupBy === "agent"}
                      <td class="px-4 py-2 font-mono text-xs">{dimensionLabel(row.agentId)}</td>
                    {/if}
                    {#if usageGroupBy === "department"}
                      <td class="px-4 py-2 font-medium">{row.departmentName ?? "Unassigned"}</td>
                      <td class="px-4 py-2 font-mono text-xs">{dimensionLabel(row.costCentre ?? undefined)}</td>
                    {/if}
                    {#if usageGroupBy === "persona"}
                      <td class="px-4 py-2">
                        {#if row.personaName}
                          <span class="font-mono text-xs font-medium">{row.personaName}</span>
                        {:else}
                          <span class="font-medium">Not attributed</span>
                          <span class="block text-xs text-[var(--ellmgate-text-secondary)]">Older usage and clients that send no persona</span>
                        {/if}
                      </td>
                    {/if}
                    <td class="px-4 py-2">{formatTokens(row.inputTokens)}</td>
                    <td class="px-4 py-2">{formatTokens(row.outputTokens)}</td>
                    <td class="px-4 py-2">{formatTokens(row.reasoningTokens)}</td>
                    <td class="px-4 py-2">{formatTokens(row.cacheReadTokens)}</td>
                    <td class="px-4 py-2">{formatTokens(row.cacheWriteTokens)}</td>
                    <td class="px-4 py-2">{formatCost(row.costMicroCents)}{#if row.unpricedRequestCount}<span class="block text-xs">+ {row.unpricedRequestCount} unpriced</span>{/if}</td>
                    <td class="px-4 py-2">{row.requestCount.toLocaleString()}</td>
                  </tr>
                {:else}
                  <EmptyState icon={BarChart3} colspan={tableColumnCount} title={loading ? "Loading usage" : usageError ? "Usage unavailable" : "No usage data"} message={loading ? "Waiting for the selected range." : usageError ? "Retry with Apply." : "No usage was recorded for the selected range."} />
                {/each}
                {#if usageData.length > 0}
                  <tr class="border-t border-[var(--ellmgate-border)] font-semibold text-[var(--ellmgate-text)] bg-[var(--ellmgate-background)]">
                    <td class="px-4 py-3" colspan={usageGroupBy === "day_model" ? 3 : usageGroupBy === "model" || usageGroupBy === "department" ? 2 : 1}>Total</td>
                    <td class="px-4 py-3">{formatTokens(usageTotals.inputTokens)}</td>
                    <td class="px-4 py-3">{formatTokens(usageTotals.outputTokens)}</td>
                    <td class="px-4 py-3">{formatTokens(usageTotals.reasoningTokens)}</td>
                    <td class="px-4 py-3">{formatTokens(usageTotals.cacheReadTokens)}</td>
                    <td class="px-4 py-3">{formatTokens(usageTotals.cacheWriteTokens)}</td>
                    <td class="px-4 py-3">{formatCost(usageTotals.costMicroCents)}</td>
                    <td class="px-4 py-3">{usageTotals.requestCount.toLocaleString()}</td>
                  </tr>
                {/if}
              </tbody>
            </table>
          </div>
        </div>
        {#if usageGroupBy === "persona"}
          <UsagePersonaNote />
        {/if}

      {:else if tab === "limits"}
        <TokenLimitsTab canManage={canManageLimits} {limits} names={limitNames} />
      {:else if tab === "gateway-budgets"}
        <GatewayBudgetsTab canManage={canManageLimits} policies={gatewayBudgetPolicies} names={budgetNames} loading={budgetsLoading} integrationKeyId={budgetKeyFilter} />
      {/if}
    {/snippet}
  </Tabs>
  {/if}
</div>

<UsageHelpSheet bind:open={showHelp} />
