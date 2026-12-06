<script lang="ts">
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { errorMessageOf } from "@vindcom/platform-core/http/error-body"
  import { MarketIntelligenceAvailabilitySchema, unavailableFromError } from "#lib/components/market-intelligence-errors.ts"
  import { readData } from "#lib/console-read.ts"
  import {
    BenchmarksReply,
    ComparisonReply,
    EndpointModelsReply,
    EndpointsReply,
    ModelsReply,
    readMarketData,
    refreshMarketData,
    type ApiEndpoint,
    type BenchmarkResult,
    type CatalogModel,
    type EndpointModel,
    type HostProvider,
    type MarketRefreshRequest,
  } from "#lib/components/market-intelligence-client.ts"
  import { onMount } from "svelte"
  import SearchInput from "#lib/components/SearchInput.svelte"
  import DataTable from "#lib/components/DataTable.svelte"
  import Tabs from "#lib/components/Tabs.svelte"
  import { addToast } from "#lib/stores/toast.svelte.ts"
  import { Server, RefreshCw } from "@lucide/svelte"

  type Availability = {
    available: boolean
    configured: boolean
    enabled: boolean
  }

  const BENCHMARK_OPTIONS = [
    { key: "intelligence", label: "Intelligence" },
    { key: "coding", label: "Coding" },
    { key: "math", label: "Math" },
    { key: "aider", label: "Aider" },
    { key: "livecodebench", label: "LiveCodeBench" },
    { key: "mmlu_pro", label: "MMLU Pro" },
    { key: "gpqa", label: "GPQA" },
    { key: "math_hard", label: "Math Hard" },
  ] as const

  let availability = $state<Availability | null>(null)
  let loadingAvailability = $state(true)
  let refreshingMarket = $state(false)
  let lastUpdated = $state<string | null>(null)
  let activeTab = $state<"pricing" | "endpoints" | "benchmarks">("pricing")

  let models = $state<CatalogModel[]>([])
  let modelsLoading = $state(false)
  let modelsLoaded = $state(false)
  let searchQuery = $state("")
  let authorFilter = $state("")
  let catalogPage = $state(1)
  let catalogPageSize = $state(25)

  let apiEndpoints = $state<ApiEndpoint[]>([])
  let endpointSlug = $state("amazon-bedrock")
  let endpointModels = $state<EndpointModel[]>([])
  let endpointLoading = $state(false)
  let endpointLoaded = $state(false)
  let endpointSearch = $state("")
  let endpointPage = $state(1)
  let endpointPageSize = $state(25)
  let compareSlug = $state("")
  let compareLoading = $state(false)
  let compareModelName = $state("")
  let compareProviders = $state<HostProvider[]>([])

  let benchmarkKey = $state<(typeof BENCHMARK_OPTIONS)[number]["key"]>("intelligence")
  let benchmarkResults = $state<BenchmarkResult[]>([])
  let benchmarksLoading = $state(false)
  let benchmarksLoaded = $state(false)
  let benchmarkPage = $state(1)
  let benchmarkPageSize = $state(25)

  const authors = $derived(
    [...new Set(models.map((m) => m.author_name).filter((a): a is string => Boolean(a)))].sort((a, b) =>
      a.localeCompare(b),
    ),
  )

  const filteredModels = $derived.by(() => {
    const q = searchQuery.trim().toLowerCase()
    return models.filter((model) => {
      if (authorFilter && (model.author_name ?? "") !== authorFilter) return false
      if (!q) return true
      const haystack = [model.model_name, model.author_name, model.slug]
        .filter(Boolean)
        .join(" ")
        .toLowerCase()
      return haystack.includes(q)
    })
  })

  const filteredEndpointModels = $derived.by(() => {
    const q = endpointSearch.trim().toLowerCase()
    if (!q) return endpointModels
    return endpointModels.filter((model) => {
      const haystack = [model.model_name, model.slug, model.pricing_source].filter(Boolean).join(" ").toLowerCase()
      return haystack.includes(q)
    })
  })

  const pagedModels = $derived(
    filteredModels.slice((catalogPage - 1) * catalogPageSize, catalogPage * catalogPageSize),
  )

  const pagedEndpointModels = $derived(
    filteredEndpointModels.slice((endpointPage - 1) * endpointPageSize, endpointPage * endpointPageSize),
  )

  const pagedBenchmarks = $derived(
    benchmarkResults.slice((benchmarkPage - 1) * benchmarkPageSize, benchmarkPage * benchmarkPageSize),
  )

  const selectedEndpointLabel = $derived(
    apiEndpoints.find((entry) => entry.slug === endpointSlug)?.label ?? endpointSlug,
  )

  function formatMoney(value: number | null | undefined): string {
    if (value === null || value === undefined || Number.isNaN(value)) return "—"
    return `$${value.toFixed(value < 1 ? 4 : 2)}`
  }

  function formatNumber(value: number | null | undefined, digits = 1): string {
    if (value === null || value === undefined || Number.isNaN(value)) return "—"
    return value.toFixed(digits)
  }

  function formatLatency(value: number | null | undefined): string {
    if (value === null || value === undefined || Number.isNaN(value)) return "—"
    return `${value.toFixed(2)}s`
  }

  function formatContext(value: number | null | undefined): string {
    if (value === null || value === undefined || Number.isNaN(value)) return "—"
    if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`
    if (value >= 1_000) return `${Math.round(value / 1_000)}K`
    return String(value)
  }

  function yesNo(value: boolean | null | undefined): string {
    if (value === true) return "Yes"
    if (value === false) return "No"
    return "—"
  }

  function benchmarkScore(row: BenchmarkResult, key: string): number | null | undefined {
    const field = `benchmark_${key}` as keyof BenchmarkResult
    const value = row[field]
    return typeof value === "number" ? value : null
  }

  async function loadAvailability(): Promise<void> {
    loadingAvailability = true
    try {
      const response = await consoleFetch("/api/v1/market-intelligence")
      if (!response.ok) {
        addToast("Failed to check Price Per Token availability", "error")
        availability = { available: false, configured: false, enabled: false }
        return
      }
      const parsed = await readData(response, MarketIntelligenceAvailabilitySchema)
      if (!parsed) throw new Error("unexpected reply")
      availability = parsed
    } catch {
      addToast("Failed to check Price Per Token availability", "error")
      availability = { available: false, configured: false, enabled: false }
    } finally {
      loadingAvailability = false
    }
  }

  function reportFailure(body: unknown, fallback: string): void {
    const unavailable = unavailableFromError(body)
    if (unavailable) {
      availability = unavailable
      return
    }
    addToast(errorMessageOf(body, fallback), "error")
  }

  async function refreshDataset(body: MarketRefreshRequest): Promise<boolean> {
    const reply = await refreshMarketData(body)
    if (reply.ok) return true
    reportFailure(reply.body, "Failed to refresh market data")
    return false
  }

  async function loadModels(force = false): Promise<void> {
    if (!availability?.available) return
    modelsLoading = true
    try {
      if (force && !(await refreshDataset({ dataset: "models" }))) return
      const reply = await readMarketData("/api/v1/market-intelligence/models?limit=1000", ModelsReply, {
        dataset: "models",
      })
      if (!reply.ok) {
        reportFailure(reply.body, "Failed to load model catalog")
        return
      }
      models = reply.data.models
      lastUpdated = reply.data.fetchedAt
      modelsLoaded = true
      catalogPage = 1
    } catch {
      addToast("Failed to load model catalog", "error")
    } finally {
      modelsLoading = false
    }
  }

  async function loadApiEndpoints(): Promise<void> {
    if (!availability?.available) return
    try {
      const reply = await readMarketData("/api/v1/market-intelligence/endpoints", EndpointsReply, null)
      if (!reply.ok) {
        reportFailure(reply.body, "Failed to load API endpoints")
        return
      }
      apiEndpoints = reply.data.endpoints
      if (apiEndpoints.length > 0 && !apiEndpoints.some((entry) => entry.slug === endpointSlug)) {
        endpointSlug = apiEndpoints[0]?.slug ?? endpointSlug
      }
    } catch {
      addToast("Failed to load API endpoints", "error")
    }
  }

  async function loadEndpointModels(): Promise<void> {
    if (!availability?.available || !endpointSlug) return
    endpointLoading = true
    try {
      const reply = await readMarketData(
        `/api/v1/market-intelligence/endpoints/${encodeURIComponent(endpointSlug)}?limit=80`,
        EndpointModelsReply,
        { dataset: "endpoint_models", endpoint: endpointSlug },
      )
      if (!reply.ok) {
        reportFailure(reply.body, "Failed to load endpoint pricing")
        return
      }
      endpointModels = reply.data.models
      endpointLoaded = true
      endpointPage = 1
    } catch {
      addToast("Failed to load endpoint pricing", "error")
    } finally {
      endpointLoading = false
    }
  }

  async function loadCompareProviders(): Promise<void> {
    const slug = compareSlug.trim()
    if (!slug) {
      addToast("Enter a model slug to compare hosts", "error")
      return
    }
    compareLoading = true
    try {
      const reply = await readMarketData(
        `/api/v1/market-intelligence/provider-comparisons?slug=${encodeURIComponent(slug)}`,
        ComparisonReply,
        { dataset: "provider_comparison", slug },
      )
      if (!reply.ok) {
        reportFailure(reply.body, "Failed to compare providers")
        compareProviders = []
        compareModelName = ""
        return
      }
      compareModelName = reply.data.modelName
      compareProviders = reply.data.providers
      queueMicrotask(() => {
        document.getElementById("mi-compare-hosts")?.scrollIntoView({ behavior: "smooth", block: "start" })
      })
    } catch {
      addToast("Failed to compare providers", "error")
    } finally {
      compareLoading = false
    }
  }

  async function loadBenchmarks(force = false): Promise<void> {
    if (!availability?.available) return
    benchmarksLoading = true
    try {
      if (force && !(await refreshDataset({ dataset: "benchmarks", benchmark: benchmarkKey }))) return
      const reply = await readMarketData(
        `/api/v1/market-intelligence/benchmarks?benchmark=${encodeURIComponent(benchmarkKey)}&limit=200`,
        BenchmarksReply,
        { dataset: "benchmarks", benchmark: benchmarkKey },
      )
      if (!reply.ok) {
        reportFailure(reply.body, "Failed to load benchmarks")
        return
      }
      benchmarkResults = reply.data.results
      lastUpdated = reply.data.fetchedAt
      benchmarksLoaded = true
      benchmarkPage = 1
    } catch {
      addToast("Failed to load benchmarks", "error")
    } finally {
      benchmarksLoading = false
    }
  }

  async function refreshMarket(): Promise<void> {
    if (refreshingMarket || !availability?.available) return
    refreshingMarket = true
    try {
      if (activeTab === "pricing") {
        await loadModels(true)
      } else if (activeTab === "benchmarks") {
        await loadBenchmarks(true)
      } else {
        await loadApiEndpoints()
        if (endpointSlug && !(await refreshDataset({ dataset: "endpoint_models", endpoint: endpointSlug }))) return
        await loadEndpointModels()
      }
      addToast("Market data refreshed from Price Per Token.")
    } finally {
      refreshingMarket = false
    }
  }

  async function ensureTabData(tab: string): Promise<void> {
    if (tab === "pricing" && !modelsLoaded && !modelsLoading) {
      await loadModels()
    }
    if (tab === "endpoints") {
      if (apiEndpoints.length === 0) {
        await loadApiEndpoints()
      }
      if (!endpointLoaded && !endpointLoading) {
        await loadEndpointModels()
      }
    }
    if (tab === "benchmarks" && !benchmarksLoaded && !benchmarksLoading) {
      await loadBenchmarks()
    }
  }

  onMount(() => {
    void (async () => {
      await loadAvailability()
      if (availability?.available) {
        await ensureTabData(activeTab)
      }
    })()
  })

  $effect(() => {
    void searchQuery
    void authorFilter
    catalogPage = 1
  })

  $effect(() => {
    void endpointSearch
    endpointPage = 1
  })

  $effect(() => {
    if (!availability?.available) return
    void ensureTabData(activeTab)
  })
</script>

<div class="space-y-6">
  {#if loadingAvailability}
    <div class="card p-8 text-center text-sm text-[var(--ellmgate-text-secondary)]">Checking Price Per Token MCP…</div>
  {:else if !availability?.available}
    <div class="mx-auto flex max-w-lg flex-col items-center py-10">
      <div class="card w-full space-y-5 p-8 text-center">
        <div
          class="mx-auto flex h-12 w-12 items-center justify-center rounded-full"
          style="background: color-mix(in srgb, var(--ellmgate-primary) 15%, transparent); color: var(--ellmgate-primary)"
        >
          <Server class="h-6 w-6" />
        </div>
        <div class="space-y-2">
          <h2 class="text-lg font-semibold text-[var(--ellmgate-text)]">
            {#if !availability?.configured}
              Configure the Price Per Token MCP
            {:else}
              Enable the Price Per Token MCP
            {/if}
          </h2>
          <p class="text-sm text-[var(--ellmgate-text-secondary)]">
            {#if !availability?.configured}
              Market Intelligence needs the Price Per Token MCP to load live LLM pricing and benchmarks.
              Add it from MCP Servers → Popular integrations, then return to this page.
            {:else}
              Price Per Token is configured but disabled. Enable the MCP server on the MCP Servers page to load market data.
            {/if}
          </p>
        </div>
        <div class="flex flex-wrap items-center justify-center gap-3">
          <a href="/mcp-servers?preset=pricepertoken" class="btn-primary inline-flex items-center gap-2">
            <Server class="h-4 w-4" />
            Open Price Per Token setup
          </a>
          <button type="button" class="btn-secondary" onclick={() => void loadAvailability()}>
            Check again
          </button>
        </div>
      </div>
    </div>
  {:else}
    <div class="flex items-center justify-end gap-3">
      {#if lastUpdated}
        <span class="text-xs text-[var(--ellmgate-text-secondary)]">Updated {new Date(lastUpdated).toLocaleString()}</span>
      {/if}
      <button
        class="btn-secondary inline-flex items-center gap-2"
        onclick={refreshMarket}
        disabled={refreshingMarket}
        title="Re-fetch from Price Per Token"
      >
        <RefreshCw class="h-4 w-4 {refreshingMarket ? 'animate-spin' : ''}" />
        {refreshingMarket ? "Refreshing…" : "Refresh"}
      </button>
    </div>
    <Tabs
      bind:value={activeTab}
      tabs={[
        { id: "pricing", label: "Pricing catalog" },
        { id: "endpoints", label: "API endpoints" },
        { id: "benchmarks", label: "Benchmarks" },
      ]}
    >
      {#snippet children(tab)}
        {#if tab === "pricing"}
          <p class="mb-4 text-sm text-[var(--ellmgate-text-secondary)]">
            Direct provider list prices (OpenAI, Anthropic, Google, …). For marketplace hosts like Bedrock or Azure, use
            <button type="button" class="underline" onclick={() => { activeTab = "endpoints" }}>API endpoints</button>.
          </p>
          <div class="mb-4 flex flex-wrap items-end gap-3">
            <SearchInput bind:value={searchQuery} placeholder="Search model, provider, or slug…" maxWidth="max-w-md" />
            <div>
              <label for="mi-author" class="mb-1 block text-xs font-medium text-[var(--ellmgate-text-secondary)]">Provider</label>
              <select id="mi-author" class="select-field" bind:value={authorFilter}>
                <option value="">All providers</option>
                {#each authors as author}
                  <option value={author}>{author}</option>
                {/each}
              </select>
            </div>
            <button
              type="button"
              class="btn-ghost"
              disabled={modelsLoading}
              onclick={() => {
                modelsLoaded = false
                void loadModels()
              }}
            >
              {modelsLoading ? "Refreshing…" : "Refresh"}
            </button>
          </div>

          <DataTable
            loading={modelsLoading && !modelsLoaded}
            empty={!modelsLoading && filteredModels.length === 0}
            emptyMessage="No models match the current filters."
            columns={9}
            bind:currentPage={catalogPage}
            bind:pageSize={catalogPageSize}
            totalItems={filteredModels.length}
          >
            {#snippet header()}
              <tr>
                <th>Model</th>
                <th>Provider</th>
                <th>Context</th>
                <th>Input $/1M</th>
                <th>Output $/1M</th>
                <th>Vision</th>
                <th>Reasoning</th>
                <th>TTFT</th>
                <th>tok/s</th>
              </tr>
            {/snippet}
            {#snippet children()}
              {#each pagedModels as model (model.slug)}
                <tr>
                  <td>
                    <div class="font-medium text-[var(--ellmgate-text)]">
                      {model.model_name ?? model.slug}
                    </div>
                    <div class="text-xs text-slate-400">{model.slug}</div>
                  </td>
                  <td>{model.author_name ?? "—"}</td>
                  <td>{formatContext(model.context_length)}</td>
                  <td>{formatMoney(model.input_per_1m)}</td>
                  <td>{formatMoney(model.output_per_1m)}</td>
                  <td>{yesNo(model.supports_vision)}</td>
                  <td>{yesNo(model.supports_reasoning)}</td>
                  <td>{formatLatency(model.time_to_first_token)}</td>
                  <td>{formatNumber(model.tokens_per_second, 1)}</td>
                </tr>
              {/each}
            {/snippet}
          </DataTable>
        {:else if tab === "endpoints"}
          <p class="mb-4 text-sm text-[var(--ellmgate-text-secondary)]">
            Marketplace API hosts (Amazon Bedrock, Azure OpenAI, Groq, OpenRouter, …) with host-specific rates.
          </p>
          <div class="mb-4 flex flex-wrap items-end gap-3">
            <div>
              <label for="mi-endpoint" class="mb-1 block text-xs font-medium text-[var(--ellmgate-text-secondary)]">API endpoint</label>
              <select
                id="mi-endpoint"
                class="select-field min-w-[14rem]"
                value={endpointSlug}
                onchange={(e) => {
                  endpointSlug = e.currentTarget.value
                  endpointLoaded = false
                  endpointModels = []
                  void loadEndpointModels()
                }}
              >
                {#each apiEndpoints as endpoint}
                  <option value={endpoint.slug}>{endpoint.label}</option>
                {/each}
              </select>
            </div>
            <SearchInput bind:value={endpointSearch} placeholder="Search models on this endpoint…" maxWidth="max-w-md" />
            <button
              type="button"
              class="btn-ghost"
              disabled={endpointLoading}
              onclick={() => {
                endpointLoaded = false
                void loadEndpointModels()
              }}
            >
              {endpointLoading ? "Loading endpoint rates…" : "Refresh"}
            </button>
          </div>

          {#if endpointLoading}
            <p class="mb-3 text-xs text-[var(--ellmgate-text-secondary)]">
              Checking {selectedEndpointLabel} rates across a diverse model sample…
            </p>
          {/if}

          <DataTable
            loading={endpointLoading && !endpointLoaded}
            empty={!endpointLoading && filteredEndpointModels.length === 0}
            emptyMessage={`No priced models found on ${selectedEndpointLabel} in the sampled catalog.`}
            columns={7}
            bind:currentPage={endpointPage}
            bind:pageSize={endpointPageSize}
            totalItems={filteredEndpointModels.length}
          >
            {#snippet header()}
              <tr>
                <th>Model</th>
                <th>Input $/1M</th>
                <th>Output $/1M</th>
                <th>Source</th>
                <th>Context</th>
                <th>Vision</th>
                <th>Reasoning</th>
              </tr>
            {/snippet}
            {#snippet children()}
              {#each pagedEndpointModels as model (model.slug)}
                <tr>
                  <td>
                    <div class="font-medium text-[var(--ellmgate-text)]">
                      {model.model_name ?? model.slug}
                    </div>
                    <div class="text-xs text-slate-400">{model.slug}</div>
                    <button
                      type="button"
                      class="mt-1 text-xs text-slate-500 underline hover:text-slate-800 dark:hover:text-slate-200"
                      onclick={() => {
                        compareSlug = model.slug
                        void loadCompareProviders()
                      }}
                    >
                      Compare hosts
                    </button>
                  </td>
                  <td>{formatMoney(model.input_per_1m)}</td>
                  <td>{formatMoney(model.output_per_1m)}</td>
                  <td class="text-xs font-mono text-slate-500">{model.pricing_source ?? "—"}</td>
                  <td>{formatContext(model.context_length)}</td>
                  <td>{yesNo(model.supports_vision)}</td>
                  <td>{yesNo(model.supports_reasoning)}</td>
                </tr>
              {/each}
            {/snippet}
          </DataTable>

          <div id="mi-compare-hosts" class="card mt-6 space-y-4 p-5">
            <div>
              <h3 class="text-sm font-semibold text-[var(--ellmgate-text)]">Compare hosts for a model</h3>
              <p class="mt-1 text-xs text-[var(--ellmgate-text-secondary)]">
                See Bedrock, Azure, Groq, and other host prices side by side for one model slug.
              </p>
            </div>
            <div class="flex flex-wrap items-end gap-3">
              <div class="min-w-[16rem] flex-1">
                <label for="mi-compare-slug" class="mb-1 block text-xs font-medium text-[var(--ellmgate-text-secondary)]">Model slug</label>
                <input
                  id="mi-compare-slug"
                  class="input-field"
                  placeholder="e.g. openai-gpt-4o or anthropic-claude-sonnet-4"
                  bind:value={compareSlug}
                />
              </div>
              <button type="button" class="btn-secondary" disabled={compareLoading} onclick={() => void loadCompareProviders()}>
                {compareLoading ? "Comparing…" : "Compare hosts"}
              </button>
            </div>
            {#if compareProviders.length > 0}
              <p class="text-sm text-[var(--ellmgate-text-secondary)]">
                Hosts for <span class="font-medium text-[var(--ellmgate-text)]">{compareModelName}</span>
              </p>
              <div class="overflow-x-auto">
                <table class="data-table">
                  <thead>
                    <tr>
                      <th>Host</th>
                      <th>Slug</th>
                      <th>Input $/1M</th>
                      <th>Output $/1M</th>
                      <th>Cache read</th>
                    </tr>
                  </thead>
                  <tbody>
                    {#each compareProviders as host (host.provider_slug)}
                      <tr>
                        <td>{host.provider}</td>
                        <td class="font-mono text-xs text-slate-500">{host.provider_slug}</td>
                        <td>{formatMoney(host.input_per_1m)}</td>
                        <td>{formatMoney(host.output_per_1m)}</td>
                        <td>{formatMoney(host.cache_read_per_1m)}</td>
                      </tr>
                    {/each}
                  </tbody>
                </table>
              </div>
            {/if}
          </div>
        {:else if tab === "benchmarks"}
          <div class="mb-4 flex flex-wrap items-end gap-3">
            <div>
              <label for="mi-benchmark" class="mb-1 block text-xs font-medium text-[var(--ellmgate-text-secondary)]">Benchmark</label>
              <select
                id="mi-benchmark"
                class="select-field"
                value={benchmarkKey}
                onchange={(e) => {
                  benchmarkKey = e.currentTarget.value as typeof benchmarkKey
                  benchmarksLoaded = false
                  void loadBenchmarks()
                }}
              >
                {#each BENCHMARK_OPTIONS as option}
                  <option value={option.key}>{option.label}</option>
                {/each}
              </select>
            </div>
            <button
              type="button"
              class="btn-ghost"
              disabled={benchmarksLoading}
              onclick={() => {
                benchmarksLoaded = false
                void loadBenchmarks()
              }}
            >
              {benchmarksLoading ? "Refreshing…" : "Refresh"}
            </button>
          </div>

          <DataTable
            loading={benchmarksLoading && !benchmarksLoaded}
            empty={!benchmarksLoading && benchmarkResults.length === 0}
            emptyMessage="No benchmark results returned."
            columns={6}
            bind:currentPage={benchmarkPage}
            bind:pageSize={benchmarkPageSize}
            totalItems={benchmarkResults.length}
          >
            {#snippet header()}
              <tr>
                <th>Rank</th>
                <th>Model</th>
                <th>Provider</th>
                <th>{BENCHMARK_OPTIONS.find((o) => o.key === benchmarkKey)?.label ?? "Score"}</th>
                <th>Intelligence</th>
                <th>Coding</th>
              </tr>
            {/snippet}
            {#snippet children()}
              {#each pagedBenchmarks as row, index (row.slug)}
                <tr>
                  <td>{(benchmarkPage - 1) * benchmarkPageSize + index + 1}</td>
                  <td>
                    <div class="font-medium text-[var(--ellmgate-text)]">
                      {row.model_name ?? row.slug}
                    </div>
                    <div class="text-xs text-slate-400">{row.slug}</div>
                  </td>
                  <td>{row.author_name ?? "—"}</td>
                  <td>{formatNumber(benchmarkScore(row, benchmarkKey), 2)}</td>
                  <td>{formatNumber(row.benchmark_intelligence, 2)}</td>
                  <td>{formatNumber(row.benchmark_coding, 2)}</td>
                </tr>
              {/each}
            {/snippet}
          </DataTable>
        {/if}
      {/snippet}
    </Tabs>
  {/if}
</div>
