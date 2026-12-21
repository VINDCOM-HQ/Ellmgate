<script lang="ts">
  import { allPages } from "#lib/console-pages.ts"
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { createLatestRequest } from "#lib/utils/latest-request.ts"
  import { onMount } from "svelte"
  import Sheet from "#lib/components/Sheet.svelte"
  import { goto } from "$app/navigation"
  import { page } from "$app/state"
  import UsageBarChart from "#lib/components/UsageBarChart.svelte"
  import ModelCatalogTypeChart from "#lib/components/ModelCatalogTypeChart.svelte"
  import AgentFleetSummary from "#lib/components/AgentFleetSummary.svelte"
  import ModelsByProviderCard from "#lib/components/ModelsByProviderCard.svelte"
  import RecentActivityFeed from "#lib/components/RecentActivityFeed.svelte"
  import GatewayReachabilityNotice from "#lib/components/GatewayReachabilityNotice.svelte"
  import FleetUpdateNotice from "#lib/components/fleet/FleetUpdateNotice.svelte"
  import { ArrowRight, CheckCircle2, CircleHelp } from "@lucide/svelte"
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

  const metrics = $derived([
    {
      label: "Active agents",
      value: loading ? null : String(agentFleetSummary?.online ?? 0),
      context: agentFleetSummary ? `of ${agentFleetSummary.total} registered` : "registered agents",
      href: "/agents",
      spark: null,
    },
    {
      label: "Users",
      value: loading ? null : String(userCount ?? 0),
      context: "with access",
      href: "/users",
      spark: null,
    },
    {
      label: "Roles",
      value: loading ? null : String(roleCount ?? 0),
      context: "defined",
      href: "/roles",
      spark: null,
    },
    {
      label: "Policies",
      value: loading ? null : String(policyCount ?? 0),
      context: "in force",
      href: "/policies",
      spark: null,
    },
    {
      label: "Tokens",
      value: loading ? null : monthlyTokens !== null ? formatTokens(monthlyTokens) : "—",
      context: "this month",
      href: "/usage",
      spark: { data: dailyTokenData, color: "var(--ellmgate-primary)" },
    },
    {
      label: "Known cost",
      value: loading ? null : monthlyCost !== null ? formatCost(monthlyCost) : "—",
      context: "this month, USD",
      href: "/usage",
      spark: { data: dailyCostData, color: "var(--ellmgate-accent)" },
    },
  ])

  type AttentionItem = { tone: "red" | "amber" | "blue"; text: string; href: string; action: string }

  const attentionItems = $derived.by((): AttentionItem[] => {
    const items: AttentionItem[] = []
    if (usageUnavailable) {
      items.push({ tone: "red", text: "Usage data could not be refreshed.", href: "/usage", action: "Open usage" })
    }
    const silent = (agentFleetSummary?.stale ?? 0) + (agentFleetSummary?.offline ?? 0)
    if (silent > 0) {
      items.push({
        tone: "amber",
        text: `${silent} ${silent === 1 ? "agent has" : "agents have"} not reported in the last 2 minutes.`,
        href: "/agents",
        action: "Review fleet",
      })
    }
    if (unpricedRequests > 0) {
      items.push({
        tone: "amber",
        text: `${unpricedRequests} ${unpricedRequests === 1 ? "request" : "requests"} this month had no price, so known cost is low.`,
        href: "/models",
        action: "Set prices",
      })
    }
    if (policyCount === 0) {
      items.push({ tone: "blue", text: "No policies are in force yet.", href: "/policies", action: "Add a policy" })
    }
    return items
  })
</script>

<svelte:head>
  <title>Dashboard - {page.data.branding?.appName ?? "Admin Console"}</title>
</svelte:head>

<div class="space-y-6">
  <GatewayReachabilityNotice />
  <FleetUpdateNotice />

  <section class="relative -mx-6 -mt-6 overflow-hidden px-6 pb-2 pt-6 lg:-mx-8 lg:px-8">
    <div class="grid-motif pointer-events-none absolute inset-0" aria-hidden="true"></div>
    <div class="relative flex flex-wrap items-end justify-between gap-4">
      <div>
        <h1 class="text-[1.75rem] font-semibold leading-tight tracking-tight text-[var(--ellmgate-text)]">Overview</h1>
        <p class="mt-1 text-sm text-[var(--ellmgate-text-secondary)]">How AI is being used across your organisation right now.</p>
      </div>
      <div class="flex items-center gap-3">
        {#if refreshing || lastRefreshedAt}
          <span class="topbar-health" data-tone={refreshing ? "degraded" : "ok"} role="status">
            <span class="status-dot {refreshing ? 'animate-pulse' : ''}" data-tone={refreshing ? "amber" : "green"} aria-hidden="true"></span>
            {refreshing ? "Updating" : `Updated ${formatRefreshTime(lastRefreshedAt)}`}
          </span>
        {/if}
        <button class="icon-btn" onclick={() => { showHelp = true }} aria-label="About the dashboard" title="About the dashboard">
          <CircleHelp class="h-4 w-4" />
        </button>
      </div>
    </div>
  </section>

  <section class="card overflow-hidden" aria-label="Key figures">
    <div class="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6">
      {#each metrics as metric, index (metric.label)}
        <a
          href={metric.href}
          class="group relative flex min-h-[7.5rem] flex-col justify-between gap-2 px-5 py-4 transition-colors hover:bg-[color-mix(in_srgb,var(--ellmgate-primary)_5%,transparent)]
            {index > 0 ? 'border-l border-[var(--ellmgate-border)]' : ''}
            {index >= 2 ? 'max-md:border-t' : ''} {index >= 3 ? 'md:max-xl:border-t' : ''}
            {index === 3 ? 'md:max-xl:border-l-0' : ''} {index % 2 === 0 ? 'max-md:border-l-0' : ''}"
        >
          <span class="text-xs font-medium text-[var(--ellmgate-text-secondary)] group-hover:text-[var(--ellmgate-text)]">{metric.label}</span>
          <span class="font-display text-[1.65rem] font-semibold leading-none tabular-nums text-[var(--ellmgate-text)]">
            {#if metric.value === null}
              <span class="skeleton inline-block h-6 w-14 align-middle"></span>
            {:else}
              {metric.value}
            {/if}
          </span>
          <span class="flex items-end justify-between gap-2">
            <span class="text-xs text-[var(--ellmgate-text-secondary)]">{metric.context}</span>
            {#if metric.spark && metric.spark.data.length >= 2}
              <span class="w-20 shrink-0 opacity-90">
                {#await import("#lib/components/SparklineChart.svelte") then { default: SparklineChart }}
                  <SparklineChart data={metric.spark.data} height={24} color={metric.spark.color} fillOpacity={0} />
                {/await}
              </span>
            {/if}
          </span>
        </a>
      {/each}
    </div>
  </section>

  {#if usageUnavailable}<p role="alert" class="sr-only">Usage could not be refreshed. Unavailable values are shown as —.</p>{/if}

  <div class="grid grid-cols-1 gap-6 xl:grid-cols-3">
    <section class="card edge-line-top relative overflow-hidden xl:col-span-2" aria-labelledby="usage-heading">
      <div class="panel-header flex-wrap">
        <div>
          <h2 id="usage-heading" class="panel-title">Token usage</h2>
          <p class="mt-0.5 text-xs text-[var(--ellmgate-text-secondary)]">
            {dashboardUsageViewLabel(usageChartView)}
            {#if chartPeriodTokens !== null && !loading}
              <span class="font-mono"> · {formatTokens(chartPeriodTokens)} tokens · {formatCost(chartPeriodCost ?? 0)}</span>
            {/if}
          </p>
        </div>
        <div class="flex flex-wrap items-center justify-end gap-2">
          <div class="segmented" role="group" aria-label="Chart type">
            {#each [["bar", "Bar"], ["line", "Line"], ["pie", "Pie"]] as [type, label] (type)}
              <button
                type="button"
                class="segmented-item"
                aria-pressed={usageChartType === type}
                onclick={() => { usageChartType = type as DashboardUsageChartType }}
              >{label}</button>
            {/each}
          </div>
          <div class="segmented" role="group" aria-label="Period">
            {#each [["day", "Day"], ["month", "Month"], ["year", "Year"]] as [view, label] (view)}
              <button
                type="button"
                class="segmented-item"
                aria-pressed={usageChartView === view}
                onclick={() => setUsageChartView(view as DashboardUsageView)}
              >{label}</button>
            {/each}
          </div>
          <a href="/usage" class="icon-btn" aria-label="Open usage and limits" title="Open usage and limits">
            <ArrowRight class="h-4 w-4" />
          </a>
        </div>
      </div>
      <div class="px-5 pb-5">
        {#if chartUnavailable}
          <p role="alert" class="py-10 text-center text-sm text-[var(--ellmgate-text-secondary)]">The chart could not load. Pick a period to try again.</p>
        {:else}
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
    </section>

    <section class="card flex flex-col" aria-labelledby="attention-heading">
      <div class="panel-header">
        <h2 id="attention-heading" class="panel-title">Needs attention</h2>
        {#if !loading && attentionItems.length > 0}
          <span class="badge badge-amber tabular-nums">{attentionItems.length}</span>
        {/if}
      </div>
      <div class="flex flex-1 flex-col px-3 pb-3">
        {#if loading}
          <div class="space-y-2 px-2 py-2">
            <div class="skeleton h-4 w-4/5"></div>
            <div class="skeleton h-4 w-3/5"></div>
          </div>
        {:else if attentionItems.length === 0}
          <div class="flex flex-1 flex-col items-center justify-center gap-2 px-4 py-8 text-center">
            <span class="empty-state-icon"><CheckCircle2 class="h-5 w-5" strokeWidth={1.75} /></span>
            <p class="text-sm font-medium text-[var(--ellmgate-text)]">Nothing needs attention</p>
            <p class="text-xs text-[var(--ellmgate-text-secondary)]">
              {lastRefreshedAt ? `Checked ${formatRefreshTime(lastRefreshedAt)}` : "Agents, usage and policies look healthy."}
            </p>
          </div>
        {:else}
          <ul class="divide-y divide-[var(--ellmgate-border)]">
            {#each attentionItems as item (item.text)}
              <li class="flex items-start gap-3 px-2 py-3">
                <span class="status-dot mt-1.5" data-tone={item.tone} aria-hidden="true"></span>
                <div class="min-w-0 flex-1">
                  <p class="text-sm text-[var(--ellmgate-text)]">{item.text}</p>
                  <a href={item.href} class="link-primary mt-1 inline-block text-xs">{item.action}</a>
                </div>
              </li>
            {/each}
          </ul>
        {/if}
      </div>
    </section>
  </div>

  <div class="grid grid-cols-1 gap-6 lg:grid-cols-4">
    <section class="card lg:col-span-2" aria-labelledby="models-heading">
      <div class="panel-header flex-wrap">
        <div>
          <h2 id="models-heading" class="panel-title">Models by type</h2>
          <p class="mt-0.5 text-xs text-[var(--ellmgate-text-secondary)]">
            {modelCatalogChartViewLabel(catalogChartView)}
            {#if !loading && catalogChartModels.length > 0}
              · {catalogChartModels.length.toLocaleString()} total
            {/if}
          </p>
        </div>
        <div class="flex flex-wrap items-center justify-end gap-2">
          <div class="segmented" role="group" aria-label="Chart type">
            {#each [["bar", "Bar"], ["line", "Line"], ["pie", "Pie"]] as [type, label] (type)}
              <button
                type="button"
                class="segmented-item"
                aria-pressed={catalogChartType === type}
                onclick={() => { catalogChartType = type as ModelCatalogChartType }}
              >{label}</button>
            {/each}
          </div>
          <div class="segmented" role="group" aria-label="Model types shown">
            {#each [["active-only", "Configured"], ["all-types", "All types"]] as [view, label] (view)}
              <button
                type="button"
                class="segmented-item"
                aria-pressed={catalogChartView === view}
                onclick={() => { catalogChartView = view as ModelCatalogChartView }}
              >{label}</button>
            {/each}
          </div>
          <a href="/models" class="icon-btn" aria-label="Open the model catalogue" title="Open the model catalogue">
            <ArrowRight class="h-4 w-4" />
          </a>
        </div>
      </div>
      <div class="px-5 pb-5">
        <ModelCatalogTypeChart
          models={catalogChartModels}
          selectedFilter="all"
          chartType={catalogChartType}
          chartView={catalogChartView}
          {loading}
          onSelectFilter={handleCatalogChartFilter}
        />
      </div>
    </section>

    <ModelsByProviderCard models={catalogChartModels} {loading} />

    <section class="card" aria-labelledby="fleet-heading">
      <div class="panel-header">
        <div>
          <h2 id="fleet-heading" class="panel-title">Agent fleet</h2>
          <p class="mt-0.5 text-xs text-[var(--ellmgate-text-secondary)]">Online, stale and offline</p>
        </div>
        <a href="/agents" class="icon-btn" aria-label="Open the agent fleet" title="Open the agent fleet">
          <ArrowRight class="h-4 w-4" />
        </a>
      </div>
      <div class="px-5 pb-5">
        <AgentFleetSummary summary={agentFleetSummary} {loading} />
      </div>
    </section>
  </div>

  <section class="card" aria-labelledby="activity-heading">
    <div class="panel-header">
      <h2 id="activity-heading" class="panel-title">Recent activity</h2>
      <a href="/audit-log" class="icon-btn" aria-label="Open the audit log" title="Open the audit log">
        <ArrowRight class="h-4 w-4" />
      </a>
    </div>
    <div class="px-5 pb-4">
      <RecentActivityFeed entries={recentAudit} {loading} {formatTime} />
    </div>
  </section>
</div>

<Sheet bind:open={showHelp} title="Dashboard" width="2xl">
  {#snippet content()}
    <div class="px-6 py-5 space-y-6 text-sm text-[var(--ellmgate-text)]">
      <p>
        The dashboard provides an at-a-glance view of platform health, usage trends, and recent administrative activity.
        Data auto-refreshes every 60 seconds; the header shows <strong class="text-[var(--ellmgate-text-secondary)]">Updated …</strong> with a pulsing indicator while a refresh is in progress.
      </p>
      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Key figures</h3>
        <ul class="space-y-1.5 list-disc list-inside text-[var(--ellmgate-text-secondary)]">
          <li><strong class="text-[var(--ellmgate-text-secondary)]">Active Agents</strong> — count of fleet agents with a heartbeat within the last 2 minutes.</li>
          <li><strong class="text-[var(--ellmgate-text-secondary)]">Users / Roles / Policies</strong> — configured identity and access control counts.</li>
          <li><strong class="text-[var(--ellmgate-text-secondary)]">Tokens / Known cost</strong> — current calendar month usage with a daily trend line. Links to Usage &amp; Limits.</li>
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
          <p class="text-xs text-[var(--ellmgate-text-secondary)] pt-2 border-t border-[var(--ellmgate-border)]">
            Segmented bar shows online, stale, and offline share of all registered agents. Click Fleet to open the full agent list.
          </p>
        </div>
      </div>
      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Needs attention &amp; Recent activity</h3>
        <ul class="space-y-1.5 list-disc list-inside text-[var(--ellmgate-text-secondary)]">
          <li><strong class="text-[var(--ellmgate-text-secondary)]">Needs attention</strong> — agents that have stopped reporting, requests without a price, usage that could not refresh, and a deployment with no policies. Each item links to where it is fixed.</li>
          <li><strong class="text-[var(--ellmgate-text-secondary)]">Recent activity</strong> — latest audit trail entries (last 8).</li>
        </ul>
      </div>
    </div>
  {/snippet}
  {#snippet footer()}
    <div class="px-6 py-4 flex justify-end"><button class="btn-primary" onclick={() => { showHelp = false }}>Got it</button></div>
  {/snippet}
</Sheet>
