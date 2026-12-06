<script lang="ts">
  import { allPages } from "#lib/console-pages.ts"
  import { readData } from "#lib/console-read.ts"
  import ChargebackOnlyCard from "#lib/components/usage/ChargebackOnlyCard.svelte"
  import TokenLimitSheet from "#lib/components/usage/TokenLimitSheet.svelte"
  import TokenLimitsTab from "#lib/components/usage/TokenLimitsTab.svelte"
  import GatewayBudgetsTab from "#lib/components/usage/GatewayBudgetsTab.svelte"
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { fetchReservationHealth } from "#lib/components/usage/reservation-report.ts"
  import UsageHelpSheet from "#lib/components/usage/UsageHelpSheet.svelte"
  import type {
    DepartmentRow,
    GatewayBudgetForm,
    GatewayBudgetPolicyRow,
    GovernanceData,
    IntegrationKeyOption,
    ReservationHealth,
    RoleRow,
    TokenLimitRow,
    UserRow,
  } from "#lib/components/usage/usage-types.ts"
  import { UserRowSchema } from "#lib/components/usage/usage-types.ts"
  import { errorMessageOf } from "@vindcom/platform-core/http/error-body"
  import { createLatestRequest } from "#lib/utils/latest-request.ts"
  import { budgetPolicyBody } from "#lib/gateway-budget-form.ts"
  import {
    canViewUsageAnalytics,
    GATEWAY_BUDGET_READ_PERMISSIONS,
    holdsAny,
    RESERVATION_HEALTH_PERMISSIONS,
  } from "#lib/access-permissions.ts"
  import {
    buildTokenLimitPayload,
    emptyTokenLimitForm,
    readApiError,
    tokenLimitFormFromRecord,
    type TokenLimitFormValues,
  } from "#lib/token-limit-form.ts"
  import { onMount } from "svelte"
  import { page } from "$app/state"
  import { BarChart3, Gauge, DollarSign, Zap, CircleHelp, Timer, AlertTriangle } from "@lucide/svelte"
  import EmptyState from "#lib/components/EmptyState.svelte"
  import Tabs from "#lib/components/Tabs.svelte"
  import UsageBarChart from "#lib/components/UsageBarChart.svelte"
  import { addToast } from "#lib/stores/toast.svelte.ts"
  import { confirmDialog } from "#lib/dialogs.svelte.ts"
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


  let activeTab = $state<"analytics" | "limits" | "gateway-budgets">("analytics")
  let gatewayBudgetPolicies = $state<GatewayBudgetPolicyRow[]>([])
  let integrationKeyOptions = $state<IntegrationKeyOption[]>([])
  let gatewayBudgetForm = $state<GatewayBudgetForm>({
    scopeType: "tenant",
    integrationAccessKeyId: "",
    userId: "",
    roleId: "",
    departmentId: "",
    periodType: "daily",
    requestLimit: "1000",
    tokenLimit: "",
    costUsd: "",
    provider: "",
    model: "",
    hardLimitEnabled: true,
    enabled: true,
  })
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

  let sheetOpen = $state(false)
  let editingLimitId = $state<string | null>(null)
  let limitForm = $state<TokenLimitFormValues>(emptyTokenLimitForm())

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

  async function fetchLimits() {
    try {
      const res = await consoleFetch("/api/v1/token-limits")
      if (res.ok) {
        const json = await res.json()
        limits = json.data ?? []
      }
    } catch { }
  }

  async function fetchRoles() {
    try {
      const res = await consoleFetch("/api/v1/roles")
      if (res.ok) {
        const json = await res.json()
        roles = json.data ?? []
      }
    } catch { }
  }

  async function fetchGatewayBudgetPolicies() {
    try {
      const res = await consoleFetch("/api/v1/gateway-budget-policies")
      if (res.ok) {
        const json = await res.json()
        gatewayBudgetPolicies = json.data ?? []
      }
    } catch { }
  }

  async function fetchIntegrationKeyOptions() {
    try {
      const res = await allPages("/api/v1/integration-access-keys")
      if (res.ok) {
        const json = await res.json()
        const rows = Array.isArray(json.data) ? json.data : []
        integrationKeyOptions = rows.map((row: { id: string; label?: string }) => ({
          id: row.id,
          label: row.label ?? row.id,
        }))
      }
    } catch { }
  }

  async function saveGatewayBudgetPolicy() {
    let body: Record<string, unknown>
    try {
      body = budgetPolicyBody(gatewayBudgetForm)
    } catch (error) {
      addToast(error instanceof Error ? error.message : "Invalid budget limits", "error")
      return
    }
    const res = await consoleFetch("/api/v1/gateway-budget-policies", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    })
    if (!res.ok) {
      const body = await res.json().catch(() => ({}))
      addToast(errorMessageOf(body, "Failed to save Gateway budget."), "error")
      return
    }
    addToast("Gateway budget saved.", "success")
    await fetchGatewayBudgetPolicies()
  }

  async function deleteGatewayBudgetPolicy(id: string) {
    if (!(await confirmDialog({ title: "Delete budget policy?", message: "Remove this budget policy?" }))) {
      return
    }
    const res = await consoleFetch(`/api/v1/gateway-budget-policies/${id}`, { method: "DELETE" })
    if (!res.ok) {
      addToast("Failed to delete budget policy.", "error")
      return
    }
    addToast("Budget policy deleted.", "success")
    await fetchGatewayBudgetPolicies()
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
      const res = await consoleFetch("/api/v1/departments")
      if (res.ok) {
        const json = await res.json()
        departments = json.data ?? []
      }
    } catch { }
  }

  let analyticsReady = $state(false)
  const permissionFlags = $derived((page.data.permissionFlags ?? {}) as Record<string, boolean>)
  const canViewUsage = $derived(canViewUsageAnalytics(permissionFlags))
  const canViewGatewayBudgets = $derived(holdsAny(permissionFlags, GATEWAY_BUDGET_READ_PERMISSIONS))
  const canViewReservationHealth = $derived(holdsAny(permissionFlags, RESERVATION_HEALTH_PERMISSIONS))

  onMount(async () => {
    if (canViewGatewayBudgets && page.url.searchParams.get("tab") === "gateway-budgets") activeTab = "gateway-budgets"
    const requestedKey = page.url.searchParams.get("integrationKeyId")
    if (requestedKey) {
      gatewayBudgetForm.scopeType = "integration_key"
      gatewayBudgetForm.integrationAccessKeyId = requestedKey
    }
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

  async function saveLimit() {
    const result = buildTokenLimitPayload(limitForm)
    if (!result.ok) {
      addToast(result.error, "error")
      return
    }

    const url = editingLimitId ? `/api/v1/token-limits/${editingLimitId}` : "/api/v1/token-limits"
    const method = editingLimitId ? "PATCH" : "POST"

    try {
      const res = await consoleFetch(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(result.payload) })
      if (!res.ok) {
        addToast(await readApiError(res, editingLimitId ? "Failed to update limit." : "Failed to create limit."), "error")
        return
      }
    } catch {
      addToast("Could not reach the server. Try again.", "error")
      return
    }

    addToast(editingLimitId ? "Limit updated." : "Limit created.")
    sheetOpen = false
    editingLimitId = null
    resetLimitForm()
    await fetchLimits()
  }

  async function deleteLimit(id: string) {
    if (!(await confirmDialog({ title: "Delete limit", message: "Delete this token limit? This cannot be undone.", confirmLabel: "Delete" }))) return
    const res = await consoleFetch(`/api/v1/token-limits/${id}`, { method: "DELETE" })
    if (res.ok) {
      addToast("Limit deleted.")
      await fetchLimits()
    } else {
      addToast("Failed to delete limit.", "error")
    }
  }

  function editLimit(l: TokenLimitRow) {
    editingLimitId = l.id
    limitForm = tokenLimitFormFromRecord(l)
    sheetOpen = true
  }

  function resetLimitForm() {
    limitForm = emptyTokenLimitForm()
  }
</script>

<svelte:head>
  <title>Usage & Limits - {page.data.branding?.appName ?? "Admin Console"}</title>
</svelte:head>

<div class="space-y-6">
  <div class="flex items-center justify-between">
    <div>
      <h1 class="text-2xl font-semibold text-[var(--ellmgate-text)]">Usage & Limits</h1>
      <p class="mt-1 text-sm text-[var(--ellmgate-text-secondary)]" data-testid="usage-gateway-ops-companion">
        Companion to
        <a href="/gateway-ops" class="underline underline-offset-2 hover:text-[var(--ellmgate-text)]">Gateway Ops</a>
        for request-log aggregates and governance status. Use the Gateway budgets tab to manage integration-key request-count, token and estimated-cost budget limits, which the Gateway enforces before provider dispatch. This page is not billing, durable metrics, SIEM, or raw log explorer.
      </p>
    </div>
    <button class="icon-btn order-last" onclick={() => { showHelp = true }} aria-label="Help" title="How to monitor usage and limits">
      <CircleHelp class="h-4 w-4" />
    </button>
  </div>

  {#if !canViewUsage}
    <ChargebackOnlyCard bind:fromDate bind:toDate {exportChargeback} />
  {:else}
  <Tabs bind:value={activeTab} tabs={[
    { id: "analytics", label: "Usage Analytics" },
    { id: "limits", label: "Token Limits" },
    ...(canViewGatewayBudgets ? [{ id: "gateway-budgets", label: "Gateway budgets" }] : []),
  ]}>
    {#snippet children(tab)}
      {#if tab === "analytics"}
        <div class="flex flex-wrap items-end gap-4">
          <div>
            <label for="usage-from" class="block text-xs font-medium text-[var(--ellmgate-text-secondary)] mb-1">From (UTC)</label>
            <input id="usage-from" type="date" bind:value={fromDate} class="input-field" />
          </div>
          <div>
            <label for="usage-to" class="block text-xs font-medium text-[var(--ellmgate-text-secondary)] mb-1">To (UTC)</label>
            <input id="usage-to" type="date" bind:value={toDate} class="input-field" />
          </div>
          <div>
            <label for="usage-group-by" class="block text-xs font-medium text-[var(--ellmgate-text-secondary)] mb-1">Group By</label>
            <select id="usage-group-by" bind:value={groupBy} class="select-field">
              <option value="day">Day</option>
              <option value="model">Model</option>
              <option value="user">User</option>
              <option value="agent">Agent</option>
              <option value="department">Department</option>
            </select>
          </div>
          <button onclick={fetchUsage} class="btn-primary">Apply</button>
          {#if permissionFlags.export_chargeback || permissionFlags.manage_departments}
            <button onclick={exportChargeback} class="btn-ghost">Export Chargeback CSV</button>
          {/if}
        </div>

        {#if loading}
          <p role="status" class="mt-4 text-sm text-[var(--ellmgate-text-secondary)]">Loading the selected range…</p>
        {:else if usageError}
          <p role="alert" class="mt-4 text-sm text-[var(--ellmgate-text-secondary)]">Usage is unavailable for this range. Retry with Apply.</p>
        {/if}

        {#if governance}
          <div class="grid grid-cols-1 lg:grid-cols-3 gap-4 mt-6">
            <div class="card p-4">
              <p class="text-xs font-medium text-slate-500 mb-1">Unassigned Known Cost</p>
              <p class="text-xl font-bold">{formatCost(governance.unassignedCostMicroCents)}</p>
            </div>
            <div class="card p-4">
              <p class="text-xs font-medium text-slate-500 mb-2">Top Departments by Known Cost</p>
              {#each governance.topDepartments as dept}
                <p class="text-sm flex justify-between"><span>{dept.departmentName}</span><span>{formatCost(dept.costMicroCents)}</span></p>
              {:else}
                <p class="text-sm text-[var(--ellmgate-text-secondary)]">No department usage</p>
              {/each}
            </div>
            <div class="card p-4">
              <p class="text-xs font-medium text-slate-500 mb-2">Near / Over Limit</p>
              {#each governance.departmentsNearLimit as item}
                <p class="text-sm {item.exceeded ? 'text-red-600' : 'text-amber-600'}">{item.limitName}: {item.percentUsed}%</p>
              {:else}
                <p class="text-sm text-[var(--ellmgate-text-secondary)]">No departments near limits</p>
              {/each}
            </div>
          </div>
        {/if}

        {#if reservationHealth}
          <div class="card mt-4 p-4 space-y-2">
            <h2 class="text-sm font-semibold text-[var(--ellmgate-text)]">Outstanding reservations · last 30 days</h2>
            <p class="text-xs text-[var(--ellmgate-text-secondary)]">Unknown usage keeps its reservation until reconciled. These are reserved amounts, separate from recorded usage in the selected range.</p>
            {#each reservationHealth as item}
              <p class="text-sm text-[var(--ellmgate-text-secondary)]">{item.kind}: {item.heldCount} held · {formatTokens(item.heldTokens)} tokens · {formatCost(item.heldCostMicroCents)} known reserved cost · {item.unpricedHeldCount} unpriced{item.oldestHeldAt ? ` · oldest ${new Date(item.oldestHeldAt).toLocaleString()}` : ""}</p>
            {/each}
          </div>
        {/if}

        <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mt-6">
          <div class="card p-4">
            <div class="flex items-center gap-2 mb-1">
              <Zap class="h-4 w-4 text-slate-400" />
              <p class="text-xs font-medium text-[var(--ellmgate-text-secondary)]">Total Tokens</p>
            </div>
            <p class="text-2xl font-bold text-[var(--ellmgate-text)]">{loading || usageError ? "—" : formatTokens(totalTokensFromUsageTotal(usageTotals))}</p>
          </div>
          <div class="card p-4">
            <div class="flex items-center gap-2 mb-1">
              <DollarSign class="h-4 w-4 text-slate-400" />
              <p class="text-xs font-medium text-[var(--ellmgate-text-secondary)]">Known cost (USD)</p>
            </div>
            <p class="text-2xl font-bold text-[var(--ellmgate-text)]">{loading || usageError ? "—" : formatCost(usageTotals.costMicroCents)}</p>
            {#if !loading && !usageError}
              <p class="text-xs text-[var(--ellmgate-text-secondary)]">{usageTotals.unpricedRequestCount ?? 0} unpriced requests excluded; {usageTotals.estimatedRequestCount ?? 0} requests use estimated tokens.</p>
            {/if}
          </div>
          <div class="card p-4">
            <div class="flex items-center gap-2 mb-1">
              <BarChart3 class="h-4 w-4 text-slate-400" />
              <p class="text-xs font-medium text-[var(--ellmgate-text-secondary)]">Requests</p>
            </div>
            <p class="text-2xl font-bold text-[var(--ellmgate-text)]">{loading || usageError ? "—" : usageTotals.requestCount.toLocaleString()}</p>
          </div>
          <div class="card p-4">
            <div class="flex items-center gap-2 mb-1">
              <Gauge class="h-4 w-4 text-slate-400" />
              <p class="text-xs font-medium text-[var(--ellmgate-text-secondary)]">Active Models</p>
            </div>
            <p class="text-2xl font-bold text-[var(--ellmgate-text)]">{loading || usageError ? "—" : activeModelCount.toLocaleString()}</p>
          </div>
        </div>

        {#if usageHealth}
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-4 mt-4">
            <div class="card p-4">
              <div class="flex items-center gap-2 mb-1">
                <Timer class="h-4 w-4 text-slate-400" />
                <p class="text-xs font-medium text-[var(--ellmgate-text-secondary)]">Avg Latency</p>
              </div>
              <p class="text-2xl font-bold text-[var(--ellmgate-text)]">{formatLatencyMs(usageHealth.avgLatencyMs)}</p>
              <p class="text-xs text-slate-500 mt-1">Per usage event with recorded duration</p>
            </div>
            <div class="card p-4">
              <div class="flex items-center gap-2 mb-1">
                <AlertTriangle class="h-4 w-4 text-slate-400" />
                <p class="text-xs font-medium text-[var(--ellmgate-text-secondary)]">Gateway Error Rate</p>
              </div>
              <p class="text-2xl font-bold text-[var(--ellmgate-text)]">{formatErrorRatePercent(usageHealth.errorRatePercent)}</p>
              <p class="text-xs text-slate-500 mt-1">
                {usageHealth.gatewayChat.errors} errors of {usageHealth.gatewayChat.total} observed gateway chats;
                {usageHealth.gatewayChat.cancelled} cancelled, {usageHealth.gatewayChat.policyDenied ?? 0} policy denied,
                {usageHealth.gatewayChat.quotaExceeded ?? 0} quota denied.
              </p>
              {#if usageHealth.complete === false}<p role="status" class="text-xs text-[var(--ellmgate-text-secondary)]">Outcome coverage is incomplete; error rate is unavailable.</p>{/if}
              {#if usageHealth.export?.configured}<p class="text-xs text-[var(--ellmgate-text-secondary)]">Collector export: {usageHealth.export.failures ?? 0} failed attempts, {usageHealth.export.dropped ?? 0} dropped spans, {usageHealth.export.configurationFailures ?? 0} configuration failures.</p>{/if}
              {#if usageHealth.siem && (usageHealth.siem.pending > 0 || usageHealth.siem.retentionLost > 0)}<p class="text-xs text-[var(--ellmgate-text-secondary)]">SIEM export: {usageHealth.siem.pending} pending deliveries; {usageHealth.siem.retentionLost} expired before delivery. Pending exports remain subject to source retention.</p>{/if}
            </div>
          </div>
        {/if}

        <div class="card mt-6 overflow-hidden">
          <div class="flex flex-wrap items-center justify-between gap-4 p-4 pb-0">
            <div>
              <h2 class="text-sm font-semibold text-[var(--ellmgate-text)]">Token Usage</h2>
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
                  class="px-2.5 py-1 text-xs font-medium rounded-md transition-colors {usageChartType === 'bar' ? 'bg-[var(--ellmgate-surface)] text-[var(--ellmgate-text)] shadow-sm' : 'text-[var(--ellmgate-text-secondary)] hover:text-slate-700 dark:hover:text-slate-200'}"
                  onclick={() => { usageChartType = "bar" }}
                >
                  Bar
                </button>
                <button
                  type="button"
                  class="px-2.5 py-1 text-xs font-medium rounded-md transition-colors {usageChartType === 'line' ? 'bg-[var(--ellmgate-surface)] text-[var(--ellmgate-text)] shadow-sm' : 'text-[var(--ellmgate-text-secondary)] hover:text-slate-700 dark:hover:text-slate-200'}"
                  onclick={() => { usageChartType = "line" }}
                >
                  Line
                </button>
                <button
                  type="button"
                  class="px-2.5 py-1 text-xs font-medium rounded-md transition-colors {usageChartType === 'pie' ? 'bg-[var(--ellmgate-surface)] text-[var(--ellmgate-text)] shadow-sm' : 'text-[var(--ellmgate-text-secondary)] hover:text-slate-700 dark:hover:text-slate-200'}"
                  onclick={() => { usageChartType = "pie" }}
                >
                  Pie
                </button>
              </div>
              <div class="inline-flex rounded-lg border border-[var(--ellmgate-border)] p-0.5 bg-[var(--ellmgate-background)]">
                <button
                  type="button"
                  class="px-2.5 py-1 text-xs font-medium rounded-md transition-colors {usageChartView === 'day' ? 'bg-[var(--ellmgate-surface)] text-[var(--ellmgate-text)] shadow-sm' : 'text-[var(--ellmgate-text-secondary)] hover:text-slate-700 dark:hover:text-slate-200'}"
                  onclick={() => setUsageChartView("day")}
                >
                  Day
                </button>
                <button
                  type="button"
                  class="px-2.5 py-1 text-xs font-medium rounded-md transition-colors {usageChartView === 'month' ? 'bg-[var(--ellmgate-surface)] text-[var(--ellmgate-text)] shadow-sm' : 'text-[var(--ellmgate-text-secondary)] hover:text-slate-700 dark:hover:text-slate-200'}"
                  onclick={() => setUsageChartView("month")}
                >
                  Month
                </button>
                <button
                  type="button"
                  class="px-2.5 py-1 text-xs font-medium rounded-md transition-colors {usageChartView === 'year' ? 'bg-[var(--ellmgate-surface)] text-[var(--ellmgate-text)] shadow-sm' : 'text-[var(--ellmgate-text-secondary)] hover:text-slate-700 dark:hover:text-slate-200'}"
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
                  {#if usageGroupBy === "department"}<th class="px-4 py-3">Department</th><th class="px-4 py-3">Cost Centre</th>{/if}
                  <th class="px-4 py-3">Input</th>
                  <th class="px-4 py-3">Output</th>
                  <th class="px-4 py-3">Reasoning</th>
                  <th class="px-4 py-3">Cache Read</th>
                  <th class="px-4 py-3">Cache Write</th>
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
                          <span class="block font-mono text-xs text-slate-400">{row.date}</span>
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
                          <span class="block font-mono text-xs text-slate-400">{row.userId}</span>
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
                  <tr class="border-t border-[var(--ellmgate-border)] font-semibold text-[var(--ellmgate-text)] bg-slate-50 dark:bg-slate-800/40">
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

      {:else if tab === "limits"}
        <TokenLimitsTab {permissionFlags} {limits} {roles} {departments} bind:sheetOpen bind:editingLimitId {resetLimitForm} {editLimit} {deleteLimit} />
      {:else if tab === "gateway-budgets"}
        <GatewayBudgetsTab {permissionFlags} bind:gatewayBudgetForm {gatewayBudgetPolicies} {integrationKeyOptions} {roles} {departments} users={[...usersById.values()]} {saveGatewayBudgetPolicy} {deleteGatewayBudgetPolicy} />
      {/if}
    {/snippet}
  </Tabs>
  {/if}
</div>

<TokenLimitSheet bind:sheetOpen bind:editingLimitId bind:limitForm {roles} {departments} {saveLimit} />

<UsageHelpSheet bind:open={showHelp} />
