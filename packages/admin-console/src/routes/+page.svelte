<script lang="ts">
  import { allPages } from "#lib/console-pages.ts"
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { createLatestRequest } from "#lib/utils/latest-request.ts"
  import { onMount } from "svelte"
  import Sheet from "#lib/components/Sheet.svelte"
  import { goto } from "$app/navigation"
  import { page } from "$app/state"
  import StatCard from "#lib/components/StatCard.svelte"
  import UsageBarChart from "#lib/components/UsageBarChart.svelte"
  import ModelCatalogTypeChart from "#lib/components/ModelCatalogTypeChart.svelte"
  import AgentFleetSummary from "#lib/components/AgentFleetSummary.svelte"
  import ModelsByProviderCard from "#lib/components/ModelsByProviderCard.svelte"
  import RecentActivityFeed from "#lib/components/RecentActivityFeed.svelte"
  import GatewayReachabilityNotice from "#lib/components/GatewayReachabilityNotice.svelte"
  import FleetUpdateNotice from "#lib/components/fleet/FleetUpdateNotice.svelte"
  import {
    Monitor, Users, Shield, FileCheck, BarChart3, DollarSign,
    ArrowRight, Cpu, Zap, ScrollText, Eye, Plus, Settings,
    CircleHelp, X,
  } from "@lucide/svelte"
  import {
    DASHBOARD_REFRESH_MS,
    currentMonthRange,
    formatCost,
    formatTokens,
    parseUsageDailyRows,
    totalTokensFromRow,
    totalTokensFromUsageTotal,
    parseUsageApiPayload,
    usageReportOf,
    type UsageDayRow,
  } from "#lib/utils/usage-metrics.ts"
  import { dashboardUsageRange, dashboardUsageViewLabel, type DashboardUsageChartType, type DashboardUsageView } from "#lib/utils/usage-chart.ts"
  import { summarizeAgentFleet, type AgentFleetSummary as AgentFleetStats } from "#lib/utils/agent-fleet-status.ts"
  import type { AuditActivityEntry } from "#lib/utils/audit-display.ts"
  import type { ModelType } from "@vindcom/platform-core/schemas/llm-config"
  import { resolveModelType } from "@vindcom/platform-core/schemas/llm-config"
  import {
    modelCatalogChartViewLabel,
    type ModelCatalogChartType,
    type ModelCatalogChartView,
    type ModelCatalogFilter,
  } from "#lib/model-catalog-utils.ts"

  let agentFleetSummary = $state<AgentFleetStats | null>(null)
  let userCount = $state<number | null>(null)
  let roleCount = $state<number | null>(null)
  let policyCount = $state<number | null>(null)
  let monthlyTokens = $state<number | null>(null)
  let monthlyCost = $state<number | null>(null)
  let dailyTokenData = $state<number[]>([])
  let dailyCostData = $state<number[]>([])
  let usageDailyRows = $state<UsageDayRow[]>([])
  let recentAudit = $state<AuditActivityEntry[]>([])
  let loading = $state(true)
  let refreshing = $state(false)
  let lastRefreshedAt = $state<Date | null>(null)
  let usageUnavailable = $state(false)
  let chartUnavailable = $state(false)
  let chartLoading = $state(false)
  let chartGeneration = 0
  let unpricedRequests = $state(0)
  const dashboardRequests = createLatestRequest()
  const chartRequests = createLatestRequest()
  let showHelp = $state(false)
  let usageChartView = $state<DashboardUsageView>("day")
  let usageChartType = $state<DashboardUsageChartType>("bar")
  let chartPeriodTokens = $state<number | null>(null)
  let chartPeriodCost = $state<number | null>(null)
  let catalogChartModels = $state<Array<{ modelType: ModelType; providerId: string }>>([])
  let catalogChartType = $state<ModelCatalogChartType>("pie")
  let catalogChartView = $state<ModelCatalogChartView>("active-only")

  const usageChartRange = $derived(dashboardUsageRange(usageChartView))

  async function fetchUsageRange(from: string, to: string): Promise<{
    rows: UsageDayRow[]
    totalTokens: number
    totalCost: number
    unpricedRequests: number
  } | null> {
    try {
      const response = await consoleFetch(`/api/v1/usage?from=${from}&to=${to}&groupBy=day`)
      if (!response.ok) return null
      const report = await response.json()
      const { total } = parseUsageApiPayload(report)
      return {
        rows: parseUsageDailyRows(usageReportOf(report).rows),
        totalTokens: totalTokensFromUsageTotal(total),
        totalCost: total.costMicroCents,
        unpricedRequests: total.unpricedRequestCount ?? 0,
      }
    } catch {
      return null
    }
  }

  async function loadUsageChart(): Promise<void> {
    const generation = ++chartGeneration
    chartLoading = true
    chartUnavailable = false
    const { from, to } = dashboardUsageRange(usageChartView)
    usageDailyRows = []
    chartPeriodTokens = null
    chartPeriodCost = null
    const result = await chartRequests.run(async () => fetchUsageRange(from, to))
    if (result.status === "superseded" || generation !== chartGeneration) return
    chartLoading = false
    const usage = result.status === "success" ? result.value : null
    chartUnavailable = !usage
    if (!usage) return
    usageDailyRows = usage.rows
    dailyTokenData = usage.rows.map(totalTokensFromRow)
    dailyCostData = usage.rows.map((row) => row.costMicroCents)
    chartPeriodTokens = usage.totalTokens
    chartPeriodCost = usage.totalCost
  }

  function setUsageChartView(view: DashboardUsageView): void {
    usageChartView = view
    void loadUsageChart()
  }

  async function fetchCatalogModels(): Promise<Array<{ modelType: ModelType; providerId: string }>> {
    try {
      const res = await consoleFetch("/api/v1/models")
      if (!res.ok) return []
      const data = await res.json()
      if (!Array.isArray(data.data)) return []
      return data.data.map((model: Record<string, unknown>) => ({
        modelType: resolveModelType(
          typeof model.modelType === "string" ? (model.modelType as ModelType) : undefined,
          typeof model.modelId === "string" ? model.modelId : "",
        ),
        providerId: typeof model.providerId === "string" ? model.providerId : "",
      }))
    } catch {
      return []
    }
  }

  function handleCatalogChartFilter(filter: ModelCatalogFilter): void {
    if (filter === "all") {
      void goto("/models")
      return
    }
    void goto(`/models?type=${filter}`)
  }

  async function fetchCount(endpoint: string, filter?: (item: Record<string, unknown>) => boolean): Promise<number | null> {
    try {
      const res = await allPages(endpoint)
      if (!res.ok) return null
      const data = await res.json()
      if (!Array.isArray(data.data)) return null
      return filter ? data.data.filter(filter).length : data.data.length
    } catch {
      return null
    }
  }

  async function fetchAgents(): Promise<Array<{ lastHeartbeatAt: string | null }>> {
    try {
      const res = await allPages("/api/v1/agents")
      if (!res.ok) return []
      const data = await res.json()
      if (!Array.isArray(data.data)) return []
      return data.data.map((agent: Record<string, unknown>) => ({
        lastHeartbeatAt: typeof agent.lastHeartbeatAt === "string" ? agent.lastHeartbeatAt : null,
      }))
    } catch {
      return []
    }
  }

  async function loadDashboard(isInitial = false): Promise<void> {
    if (isInitial) {
      loading = true
    } else {
      refreshing = true
    }

    const statRange = currentMonthRange()
    const generation = ++chartGeneration
    chartRequests.cancel()
    chartLoading = true

    const result = await dashboardRequests.run(async () => Promise.all([
      fetchAgents(),
      fetchCount("/api/v1/users"),
      fetchCount("/api/v1/roles"),
      fetchCount("/api/v1/policies"),
      consoleFetch("/api/v1/audit-trail?limit=8")
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
      fetchUsageRange(statRange.from, statRange.to),
      fetchUsageRange(usageChartRange.from, usageChartRange.to),
      fetchCatalogModels(),
    ]))
    if (result.status === "superseded") return
    if (result.status !== "success") {
      usageUnavailable = true
      monthlyTokens = null
      monthlyCost = null
      if (generation === chartGeneration) {
        chartLoading = false
        chartUnavailable = true
      }
      loading = false
      refreshing = false
      return
    }
    const [agentRows, users, roles, policies, audit, statUsage, chartUsage, catalogModels] = result.value

    agentFleetSummary = summarizeAgentFleet(agentRows)
    userCount = users
    roleCount = roles
    policyCount = policies
    recentAudit = audit?.data ?? []

    if (statUsage) {
      monthlyTokens = statUsage.totalTokens
      monthlyCost = statUsage.totalCost
      unpricedRequests = statUsage.unpricedRequests
    } else {
      monthlyTokens = null
      monthlyCost = null
    }

    if (generation === chartGeneration && chartUsage) {
      usageDailyRows = chartUsage.rows
      dailyTokenData = chartUsage.rows.map(totalTokensFromRow)
      dailyCostData = chartUsage.rows.map((row) => row.costMicroCents)
      chartPeriodTokens = chartUsage.totalTokens
      chartPeriodCost = chartUsage.totalCost
    } else if (generation === chartGeneration) {
      usageDailyRows = []
      dailyTokenData = []
      dailyCostData = []
      chartPeriodTokens = null
      chartPeriodCost = null
    }

    catalogChartModels = catalogModels

    if (generation === chartGeneration) {
      chartLoading = false
      chartUnavailable = !chartUsage
    }
    usageUnavailable = !statUsage
    if (!usageUnavailable && !chartUnavailable && !chartLoading) lastRefreshedAt = new Date()
    loading = false
    refreshing = false
  }

  onMount(() => {
    void loadDashboard(true)

    const refreshTimer = setInterval(() => {
      void loadDashboard(false)
    }, DASHBOARD_REFRESH_MS)

    return () => {
      clearInterval(refreshTimer)
      dashboardRequests.cancel()
      chartRequests.cancel()
    }
  })

  function formatTime(iso: string): string {
    try {
      const d = new Date(iso)
      const now = new Date()
      const diffMs = now.getTime() - d.getTime()
      const diffMin = Math.floor(diffMs / 60000)
      if (diffMin < 1) return "just now"
      if (diffMin < 60) return `${diffMin}m ago`
      const diffHr = Math.floor(diffMin / 60)
      if (diffHr < 24) return `${diffHr}h ago`
      return `${Math.floor(diffHr / 24)}d ago`
    } catch {
      return iso
    }
  }

  function formatRefreshTime(date: Date | null): string {
    if (!date) return ""
    return formatTime(date.toISOString())
  }

  const quickLinks = [
    { href: "/agents", label: "Agent Fleet", icon: Monitor, description: "Monitor active agents" },
    { href: "/models", label: "Models", icon: Cpu, description: "Configure LLM providers" },
    { href: "/policies", label: "Policies", icon: FileCheck, description: "Manage access policies" },
    { href: "/usage", label: "Usage & Limits", icon: BarChart3, description: "Token usage analytics" },
    { href: "/audit-log", label: "Audit Log", icon: ScrollText, description: "Review activity logs" },
    { href: "/shadow-ai", label: "Shadow AI", icon: Eye, description: "Detect unauthorized AI" },
    { href: "/users", label: "Add Users", icon: Plus, description: "Manage SSO users" },
    { href: "/settings", label: "Settings", icon: Settings, description: "System configuration" },
  ]
</script>

<svelte:head>
  <title>Dashboard - {page.data.branding?.appName ?? "Admin Console"}</title>
</svelte:head>

<div class="space-y-8">
  <GatewayReachabilityNotice />
  <FleetUpdateNotice />
  <div class="flex items-start justify-between gap-4">
    <div>
      <h1 class="text-2xl font-semibold text-[var(--ellmgate-text)]">Dashboard</h1>
      <p class="mt-1 text-sm text-[var(--ellmgate-text-secondary)]">Overview of your enterprise AI platform.</p>
    </div>
    <div class="flex items-center gap-3 shrink-0">
      <button class="icon-btn order-last" onclick={() => { showHelp = true }} aria-label="Help" title="About the dashboard">
        <CircleHelp class="h-4 w-4" />
      </button>
      {#if lastRefreshedAt}
      <p class="text-xs text-slate-400 shrink-0 pt-1 flex items-center gap-1.5">
        {#if refreshing}
          <span class="inline-block h-1.5 w-1.5 rounded-full bg-emerald-500 animate-pulse"></span>
          Updating…
        {:else}
          Usage updated {formatRefreshTime(lastRefreshedAt)}
        {/if}
      </p>
      {/if}
    </div>
  </div>

  {#if usageUnavailable}<p role="alert" class="text-sm text-[var(--ellmgate-text-secondary)]">Usage could not be refreshed. Unavailable values are shown as —.</p>{/if}
  {#if unpricedRequests > 0}<p class="text-sm text-[var(--ellmgate-text-secondary)]">Known cost excludes {unpricedRequests} unpriced requests this month.</p>{/if}
  <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-4">
    <StatCard
      label="Active Agents"
      value={loading ? "–" : String(agentFleetSummary?.online ?? 0)}
      glass
      href="/agents"
    >
      {#snippet icon()}
        <Monitor class="h-5 w-5 text-emerald-500" />
      {/snippet}
    </StatCard>

    <StatCard
      label="Users"
      value={loading ? "–" : String(userCount ?? 0)}
      glass
      href="/users"
    >
      {#snippet icon()}
        <Users class="h-5 w-5 text-blue-500" />
      {/snippet}
    </StatCard>

    <StatCard
      label="Roles"
      value={loading ? "–" : String(roleCount ?? 0)}
      glass
      href="/roles"
    >
      {#snippet icon()}
        <Shield class="h-5 w-5 text-[var(--ellmgate-accent)]" />
      {/snippet}
    </StatCard>

    <StatCard
      label="Policies"
      value={loading ? "–" : String(policyCount ?? 0)}
      glass
      href="/policies"
    >
      {#snippet icon()}
        <FileCheck class="h-5 w-5 text-amber-500" />
      {/snippet}
    </StatCard>

    <StatCard
      label="Monthly Tokens"
      value={loading ? "–" : (monthlyTokens !== null ? formatTokens(monthlyTokens) : "—")}
      glass
      href="/usage"
      sparklineData={dailyTokenData}
      sparklineColor="var(--ellmgate-primary)"
    >
      {#snippet icon()}
        <Zap class="h-5 w-5 text-cyan-500" />
      {/snippet}
    </StatCard>

    <StatCard
      label="Monthly Cost (USD)"
      value={loading ? "–" : (monthlyCost !== null ? formatCost(monthlyCost) : "—")}
      glass
      href="/usage"
      sparklineData={dailyCostData}
      sparklineColor="#f43f5e"
    >
      {#snippet icon()}
        <DollarSign class="h-5 w-5 text-rose-500" />
      {/snippet}
    </StatCard>
  </div>

  <div class="card">
    <div class="flex items-center justify-between px-6 pt-5 pb-4 gap-4">
      <div>
        <h2 class="text-sm font-semibold text-[var(--ellmgate-text)]">Token Usage</h2>
        <p class="text-xs text-[var(--ellmgate-text-secondary)] mt-0.5">
            {dashboardUsageViewLabel(usageChartView)}
          {#if chartPeriodTokens !== null && !loading}
            · {formatTokens(chartPeriodTokens)} total · {formatCost(chartPeriodCost ?? 0)} known cost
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
        <a href="/usage" class="icon-btn" aria-label="View usage details" title="View usage details">
          <ArrowRight class="h-4 w-4" />
        </a>
      </div>
    </div>
    <div class="px-6 pb-6">
      {#if chartUnavailable}<p role="alert" class="text-sm text-[var(--ellmgate-text-secondary)]">Chart unavailable. Select a range to retry.</p>{:else}
      <UsageBarChart
        rows={usageDailyRows}
        from={usageChartRange.from}
        to={usageChartRange.to}
        view={usageChartView}
        chartType={usageChartType}
        loading={loading || chartLoading}
      />
      {/if}
    </div>
  </div>

  <div class="grid grid-cols-1 lg:grid-cols-4 gap-6">
    <div class="lg:col-span-2 card">
      <div class="flex items-center justify-between px-6 pt-5 pb-4 gap-4">
        <div>
          <h2 class="text-sm font-semibold text-[var(--ellmgate-text)]">Models by Type</h2>
          <p class="text-xs text-[var(--ellmgate-text-secondary)] mt-0.5">
            {modelCatalogChartViewLabel(catalogChartView)}
            {#if !loading && catalogChartModels.length > 0}
              · {catalogChartModels.length.toLocaleString()} total
            {/if}
          </p>
        </div>
        <div class="flex flex-wrap items-center justify-end gap-2 shrink-0">
          <div class="inline-flex rounded-lg border border-[var(--ellmgate-border)] p-0.5 bg-[var(--ellmgate-background)]">
            <button
              type="button"
              class="px-2.5 py-1 text-xs font-medium rounded-md transition-colors {catalogChartType === 'bar' ? 'bg-[var(--ellmgate-surface)] text-[var(--ellmgate-text)] shadow-sm' : 'text-[var(--ellmgate-text-secondary)] hover:text-slate-700 dark:hover:text-slate-200'}"
              onclick={() => { catalogChartType = "bar" }}
            >
              Bar
            </button>
            <button
              type="button"
              class="px-2.5 py-1 text-xs font-medium rounded-md transition-colors {catalogChartType === 'line' ? 'bg-[var(--ellmgate-surface)] text-[var(--ellmgate-text)] shadow-sm' : 'text-[var(--ellmgate-text-secondary)] hover:text-slate-700 dark:hover:text-slate-200'}"
              onclick={() => { catalogChartType = "line" }}
            >
              Line
            </button>
            <button
              type="button"
              class="px-2.5 py-1 text-xs font-medium rounded-md transition-colors {catalogChartType === 'pie' ? 'bg-[var(--ellmgate-surface)] text-[var(--ellmgate-text)] shadow-sm' : 'text-[var(--ellmgate-text-secondary)] hover:text-slate-700 dark:hover:text-slate-200'}"
              onclick={() => { catalogChartType = "pie" }}
            >
              Pie
            </button>
          </div>
          <div class="inline-flex rounded-lg border border-[var(--ellmgate-border)] p-0.5 bg-[var(--ellmgate-background)]">
            <button
              type="button"
              class="px-2.5 py-1 text-xs font-medium rounded-md transition-colors {catalogChartView === 'active-only' ? 'bg-[var(--ellmgate-surface)] text-[var(--ellmgate-text)] shadow-sm' : 'text-[var(--ellmgate-text-secondary)] hover:text-slate-700 dark:hover:text-slate-200'}"
              onclick={() => { catalogChartView = "active-only" }}
            >
              Configured
            </button>
            <button
              type="button"
              class="px-2.5 py-1 text-xs font-medium rounded-md transition-colors {catalogChartView === 'all-types' ? 'bg-[var(--ellmgate-surface)] text-[var(--ellmgate-text)] shadow-sm' : 'text-[var(--ellmgate-text-secondary)] hover:text-slate-700 dark:hover:text-slate-200'}"
              onclick={() => { catalogChartView = "all-types" }}
            >
              All types
            </button>
          </div>
          <a href="/models" class="icon-btn" aria-label="Model catalog" title="Model catalog">
            <ArrowRight class="h-4 w-4" />
          </a>
        </div>
      </div>
      <div class="px-6 pb-6">
        <ModelCatalogTypeChart
          models={catalogChartModels}
          selectedFilter="all"
          chartType={catalogChartType}
          chartView={catalogChartView}
          {loading}
          onSelectFilter={handleCatalogChartFilter}
        />
      </div>
    </div>

    <ModelsByProviderCard models={catalogChartModels} {loading} />

    <div class="card">
      <div class="flex items-center justify-between px-6 pt-5 pb-4">
        <div>
          <h2 class="text-sm font-semibold text-[var(--ellmgate-text)]">Agent Fleet</h2>
          <p class="text-xs text-[var(--ellmgate-text-secondary)] mt-0.5">Online, stale, and offline registrations</p>
        </div>
        <a href="/agents" class="icon-btn" aria-label="Agent fleet" title="Agent fleet">
          <ArrowRight class="h-4 w-4" />
        </a>
      </div>
      <div class="px-6 pb-6">
        <AgentFleetSummary summary={agentFleetSummary} {loading} />
      </div>
    </div>
  </div>

  <div class="grid grid-cols-1 lg:grid-cols-3 gap-6">
    <div class="lg:col-span-2 card">
      <div class="flex items-center justify-between px-6 pt-5 pb-4">
        <h2 class="text-sm font-semibold text-[var(--ellmgate-text)]">Recent Activity</h2>
        <a href="/audit-log" class="icon-btn" aria-label="View all activity" title="View all activity">
          <ArrowRight class="h-4 w-4" />
        </a>
      </div>

      <div class="px-6 pb-4">
        <RecentActivityFeed entries={recentAudit} {loading} {formatTime} />
      </div>
    </div>

    <div class="card">
      <div class="px-6 pt-5 pb-4">
        <h2 class="text-sm font-semibold text-[var(--ellmgate-text)]">Quick Actions</h2>
      </div>
      <div class="px-4 pb-4 space-y-1">
        {#each quickLinks as link}
          {@const LinkIcon = link.icon}
          <a
            href={link.href}
            class="flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm text-[var(--ellmgate-text-secondary)] hover:bg-[color-mix(in_srgb,var(--ellmgate-primary)_6%,transparent)] hover:text-slate-900 dark:hover:text-white transition-colors group"
          >
            <span class="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-slate-100 dark:bg-slate-700/50 group-hover:bg-slate-200 dark:group-hover:bg-slate-700 transition-colors">
              <LinkIcon class="h-4 w-4" />
            </span>
            <div class="min-w-0">
              <div class="font-medium">{link.label}</div>
              <div class="text-xs text-[var(--ellmgate-text-secondary)]">{link.description}</div>
            </div>
            <ArrowRight class="h-3.5 w-3.5 ml-auto shrink-0 opacity-0 -translate-x-1 group-hover:opacity-100 group-hover:translate-x-0 transition-all" />
          </a>
        {/each}
      </div>
    </div>
  </div>
</div>

<Sheet bind:open={showHelp} title="Dashboard" width="2xl">
  {#snippet content()}
    <div class="px-6 py-5 space-y-6 text-sm text-[var(--ellmgate-text)]">
      <p>
        The dashboard provides an at-a-glance view of platform health, usage trends, and recent administrative activity.
        Data auto-refreshes every 60 seconds; the header shows <strong class="text-[var(--ellmgate-text-secondary)]">Updated …</strong> with a pulsing indicator while a refresh is in progress.
      </p>
      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Stat Cards</h3>
        <ul class="space-y-1.5 list-disc list-inside text-[var(--ellmgate-text-secondary)]">
          <li><strong class="text-[var(--ellmgate-text-secondary)]">Active Agents</strong> — count of fleet agents with a heartbeat within the last 2 minutes.</li>
          <li><strong class="text-[var(--ellmgate-text-secondary)]">Users / Roles / Policies</strong> — configured identity and access control counts.</li>
          <li><strong class="text-[var(--ellmgate-text-secondary)]">Monthly Tokens / Cost</strong> — current calendar month usage with sparkline trend. Links to Usage &amp; Limits.</li>
        </ul>
      </div>
      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Token Usage Chart</h3>
        <ul class="space-y-1.5 list-disc list-inside text-[var(--ellmgate-text-secondary)]">
          <li><strong class="text-[var(--ellmgate-text-secondary)]">Chart type</strong> — Bar, Line, or Pie.</li>
          <li><strong class="text-[var(--ellmgate-text-secondary)]">Period</strong> — Day (every day this month), Month (every month this year), or Year (2 years before and after).</li>
          <li>Subtitle shows total tokens and cost for the selected period.</li>
        </ul>
      </div>
      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Models by Type</h3>
        <ul class="space-y-1.5 list-disc list-inside text-[var(--ellmgate-text-secondary)]">
          <li><strong class="text-[var(--ellmgate-text-secondary)]">Chart type</strong> — Bar, Line, or Pie (concentric rings).</li>
          <li><strong class="text-[var(--ellmgate-text-secondary)]">View</strong> — Configured types only, or all supported model types.</li>
          <li>Click a segment to open the Model Catalog filtered by that type.</li>
        </ul>
      </div>
      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Agent Fleet</h3>
        <div class="bg-[var(--ellmgate-background)] rounded-lg p-4 border border-[var(--ellmgate-border)] space-y-2 text-[var(--ellmgate-text-secondary)]">
          <div><span class="badge badge-green text-[10px]">Online</span> Heartbeat within 2 minutes.</div>
          <div><span class="badge badge-amber text-[10px]">Stale</span> Last heartbeat 2–10 minutes ago.</div>
          <div><span class="badge badge-gray text-[10px]">Offline</span> No heartbeat for 10+ minutes, or never connected.</div>
          <p class="text-xs text-slate-400 pt-2 border-t border-[var(--ellmgate-border)]">
            Segmented bar shows online, stale, and offline share of all registered agents. Click Fleet to open the full agent list.
          </p>
        </div>
      </div>
      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Recent Activity &amp; Quick Actions</h3>
        <ul class="space-y-1.5 list-disc list-inside text-[var(--ellmgate-text-secondary)]">
          <li><strong class="text-[var(--ellmgate-text-secondary)]">Recent Activity</strong> — latest audit trail entries (last 8).</li>
          <li><strong class="text-[var(--ellmgate-text-secondary)]">Quick Actions</strong> — shortcuts to Agent Fleet, Models, Policies, Usage, Audit Log, Shadow AI, Users, and Settings.</li>
        </ul>
      </div>
    </div>
  {/snippet}
  {#snippet footer()}
    <div class="px-6 py-4 flex justify-end"><button class="btn-primary" onclick={() => { showHelp = false }}>Got it</button></div>
  {/snippet}
</Sheet>
