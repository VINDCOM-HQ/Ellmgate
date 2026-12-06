<script lang="ts">
  import ConfiguredModelsTable from "./ConfiguredModelsTable.svelte"
  import ModelsOverviewCards from "./ModelsOverviewCards.svelte"
  import ModelCatalogBrowser from "./ModelCatalogBrowser.svelte"
  import ModelEditorSheet from "./ModelEditorSheet.svelte"
  import { consoleFetch } from "#lib/console-fetch.ts"
  import ModelsHelpSheet from "#lib/components/models/ModelsHelpSheet.svelte"
  import { errorMessageOf } from "@vindcom/platform-core/http/error-body"
  import { onMount } from "svelte"
  import { page } from "$app/state"
  import PageHeader from "#lib/components/PageHeader.svelte"
  import IntegrationLogo from "#lib/components/IntegrationLogo.svelte"
  import MarketIntelligencePanel from "#lib/components/MarketIntelligencePanel.svelte"
  import ConfirmDialog from "#lib/components/ConfirmDialog.svelte"
  import { addToast } from "#lib/stores/toast.svelte.ts"
  import { Plus, CircleHelp, CircleCheck, Circle } from "@lucide/svelte"
  import type { ModelType } from "@vindcom/platform-core/schemas/llm-config"
  import { resolveModelType } from "@vindcom/platform-core/schemas/llm-config"
  import {
    MODEL_CATALOG_CARDS,
    isEmbeddingCatalogProvider,
    matchesCatalogFilter,
    type ModelCatalogChartType,
    type ModelCatalogChartView,
    type ModelCatalogFilter,
  } from "#lib/model-catalog-utils.ts"
  import {
    SUPPORTED_PROVIDERS,
    DEFAULT_FORM,
    OPENAI_REGIONS,
    deserializeGoogleSafety,
    serializeGoogleSafety,
    detectOpenaiRegion,
    providerAccent,
    PROVIDER_ACCENTS,
    buildPricingOverride,
    cataloguePricingStateFrom,
    overrideFieldsFrom,
    capabilityFieldsFrom,
    type CatalogModel,
    type CataloguePricingState,
    type CatalogProvider,
    type LlmConfig,
    type ModelForm,
    type ProviderConfig,
    type RoleSummary,
  } from "./models-form-utils"
  import { catalogueModelOptionFields, modelOptionsFromForm } from "./model-options-payload"
  import { GATEWAY_ADMIN_GOVERNANCE_COPY } from "#lib/utils/gateway-admin-governance.ts"
  import { notifyGettingStartedChanged } from "#lib/getting-started/events.ts"

  let models: LlmConfig[] = $state([])
  let availableRoles: RoleSummary[] = $state([])
  let loading = $state(true)
  let filterText = $state("")
  let filterProvider = $state("")
  let filterModelType = $state<ModelCatalogFilter>("all")
  let catalogChartType = $state<ModelCatalogChartType>("pie")
  let catalogChartView = $state<ModelCatalogChartView>("active-only")
  const catalogChartModels = $derived(
    models.map((model) => ({ modelType: resolveModelType(model.modelType, model.modelId) })),
  )
  const filterProviderOptions = $derived(
    [...new Set(models.map((m) => m.providerId))].sort((a, b) => a.localeCompare(b)),
  )
  const PROVIDER_LABELS = new Map<string, string>(SUPPORTED_PROVIDERS.map((p) => [p.id, p.label] as [string, string]))
  const providerBreakdown = $derived.by(() => {
    const counts = new Map<string, number>()
    for (const m of models) counts.set(m.providerId, (counts.get(m.providerId) ?? 0) + 1)
    return [...counts.entries()]
      .map(([id, count]) => ({ id, count, label: PROVIDER_LABELS.get(id) ?? id }))
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
  })
  const providerBreakdownMax = $derived(Math.max(1, ...providerBreakdown.map((r) => r.count)))
  const filteredModels = $derived(
    models.filter((m) => {
      const modelType = resolveModelType(m.modelType, m.modelId)
      if (!matchesCatalogFilter(modelType, filterModelType)) return false
      if (filterProvider && m.providerId !== filterProvider) return false
      const q = filterText.trim().toLowerCase()
      if (!q) return true
      return m.providerId.toLowerCase().includes(q) || m.modelId.toLowerCase().includes(q)
    }),
  )
  let saving = $state(false)
  let sheetOpen = $state(false)
  let editingId: string | null = $state(null)
  let deleteConfirmId: string | null = $state(null)
  let showHelp = $state(false)
  let cataloguePricing = $state<CataloguePricingState>({ status: "idle" })
  let cataloguePricingRequestId = 0

  let catalog = $state<CatalogProvider[]>([])
  let catalogLoading = $state(false)
  let catalogError = $state(false)
  let activeTab = $state<"configured" | "catalog" | "market">("configured")
  let catalogSearch = $state("")
  let catalogProviderFilter = $state("anthropic")
  let catalogCapability = $state<"all" | "reasoning" | "tools" | "vision">("all")
  let catalogLoaded = false
  let catalogRefreshing = $state(false)
  let flippingKey = $state<string | null>(null)

  const filteredCatalog = $derived.by(() => {
    const query = catalogSearch.trim().toLowerCase()
    const capability = catalogCapability
    return catalog
      .filter((provider) => !catalogProviderFilter || provider.id === catalogProviderFilter)
      .map((provider) => ({
        ...provider,
        models: provider.models.filter((model) => {
          if (capability === "reasoning" && !model.reasoning) return false
          if (capability === "tools" && !model.toolCall) return false
          if (capability === "vision" && !model.inputModalities.includes("image")) return false
          if (!query) return true
          return (
            model.name.toLowerCase().includes(query) ||
            model.id.toLowerCase().includes(query) ||
            provider.name.toLowerCase().includes(query)
          )
        }),
      }))
      .filter((provider) => provider.models.length > 0)
  })

  const catalogResultCount = $derived(filteredCatalog.reduce((sum, provider) => sum + provider.models.length, 0))

  const configuredModelKeys = $derived(new Set(models.map((m) => `${m.providerId}\u0000${m.modelId}`)))

  function isModelConfigured(providerId: string, modelId: string): boolean {
    return configuredModelKeys.has(`${providerId}\u0000${modelId}`)
  }

  function formatTokenLimit(count: number | null): string {
    if (!count) return "—"
    if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(count % 1_000_000 === 0 ? 0 : 1)}M`
    if (count >= 1000) return `${Math.round(count / 1000)}K`
    return String(count)
  }

  let form: ModelForm = $state({ ...DEFAULT_FORM })
  let catalogueOutputLimitLabel = $state<string | null>(null)

  const configuredProviderIds = $derived(new Set(models.map((m) => m.providerId)))
  const providerKeyStatus = $derived(
    SUPPORTED_PROVIDERS.map((p) => ({
      id: p.id,
      label: p.label,
      configured: configuredProviderIds.has(p.id),
    })),
  )

  let trackerOpen = $state(false)
  $effect(() => {
    if (sheetOpen) {
      const timer = setTimeout(() => { trackerOpen = true }, 350)
      return () => clearTimeout(timer)
    }
    trackerOpen = false
  })
  const visibleProviders = $derived(
    form.modelType === "embedding"
      ? SUPPORTED_PROVIDERS.filter((provider) => isEmbeddingCatalogProvider(provider.id))
      : SUPPORTED_PROVIDERS,
  )
  const isLlmModelForm = $derived(form.modelType === "llm")
  const canUseAdvancedModelConfig = $derived(
    page.data.licenseFeatureAccess?.customModels === "available",
  )

  function rememberCatalogueOutputLimit(limit: number | null): void {
    const limitLabel = limit ? `Catalogue output limit: ${formatTokenLimit(limit)} tokens.` : null
    catalogueOutputLimitLabel =
      !canUseAdvancedModelConfig && limitLabel
        ? `${limitLabel} Community Edition leaves enforcement with the provider.`
        : null
  }

  async function loadModels() {
    try {
      const response = await consoleFetch("/api/v1/models")
      if (response.ok) {
        const data = await response.json()
        models = data.data ?? []
      }
    } catch {
    } finally {
      loading = false
    }
  }

  async function loadRoles() {
    try {
      const response = await consoleFetch("/api/v1/roles")
      if (response.ok) {
        const data = await response.json()
        availableRoles = (data.data ?? []).map((r: Record<string, unknown>) => ({
          id: r.id as string,
          name: r.name as string,
        }))
      }
    } catch {
    }
  }

  async function loadCataloguePricing(providerId: string, modelId: string) {
    const requestId = ++cataloguePricingRequestId
    cataloguePricing = { status: "loading" }
    try {
      const response = await consoleFetch("/api/v1/model-pricing/resolutions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ providerId, modelId }),
      })
      const body = await response.json().catch(() => null)
      if (requestId !== cataloguePricingRequestId) return
      cataloguePricing = cataloguePricingStateFrom(response.status, body)
    } catch {
      if (requestId === cataloguePricingRequestId) cataloguePricing = { status: "error" }
    }
  }

  const pricingLookupKey = $derived(sheetOpen ? `${form.providerId.trim()}\u0000${form.modelId.trim()}` : "")
  $effect(() => {
    const [providerId = "", modelId = ""] = pricingLookupKey.split("\u0000")
    if (!providerId || !modelId) {
      cataloguePricingRequestId += 1
      cataloguePricing = { status: "idle" }
      return
    }
    const timer = setTimeout(() => void loadCataloguePricing(providerId, modelId), 300)
    return () => clearTimeout(timer)
  })

  onMount(async () => {
    const typeParam = page.url.searchParams.get("type")
    if (typeParam === "all") {
      filterModelType = "all"
    } else if (typeParam) {
      const card = MODEL_CATALOG_CARDS.find((entry) => entry.id === typeParam)
      if (card?.selectable) filterModelType = typeParam as ModelCatalogFilter
    }
    await Promise.all([loadModels(), loadRoles(), loadCatalog()])
  })

  function resetForm() {
    form = { ...DEFAULT_FORM }
    catalogueOutputLimitLabel = null
    sheetOpen = false
    editingId = null
  }

  function openAddModel(modelType: ModelType = "llm") {
    form = { ...DEFAULT_FORM, modelType }
    catalogueOutputLimitLabel = null
    editingId = null
    sheetOpen = true
  }

  async function loadCatalog(force = false) {
    if (!force && (catalogLoaded || catalogLoading)) return
    catalogLoading = true
    catalogError = false
    try {
      const res = await consoleFetch("/api/v1/model-catalog")
      if (!res.ok) throw new Error("request failed")
      const { data } = await res.json()
      catalog = data ?? []
      catalogLoaded = true
    } catch {
      catalogError = true
    } finally {
      catalogLoading = false
    }
  }

  async function refreshCatalog() {
    if (catalogRefreshing) return
    catalogRefreshing = true
    try {
      const res = await consoleFetch("/api/v1/model-catalog/refreshes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
      })
      if (!res.ok) {
        addToast("Failed to refresh the model catalog.", "error")
        return
      }
      await loadCatalog(true)
      addToast("Model catalog refreshed from models.dev.")
    } catch {
      addToast("Failed to refresh the model catalog.", "error")
    } finally {
      catalogRefreshing = false
    }
  }

  function openFromCatalog(providerId: string, model: CatalogModel) {
    rememberCatalogueOutputLimit(model.outputLimit)
    form = {
      ...DEFAULT_FORM,
      modelType: resolveModelType("llm", model.id),
      providerId,
      providerIsCustom: false,
      modelId: model.id,
      ...capabilityFieldsFrom(model.reasoning ? { reasoning: true } : {}, model.inputModalities),
      ...catalogueModelOptionFields(model.outputLimit, canUseAdvancedModelConfig),
    }
    editingId = null
    sheetOpen = true
  }

  function selectFromCatalog(providerId: string, model: CatalogModel) {
    if (flippingKey) return
    flippingKey = `${providerId} ${model.id}`
    setTimeout(() => {
      openFromCatalog(providerId, model)
      flippingKey = null
    }, 260)
  }

  function handleChartFilter(filter: ModelCatalogFilter) {
    if (filter !== "all") {
      const card = MODEL_CATALOG_CARDS.find((entry) => entry.id === filter)
      if (!card?.selectable) return
    }
    filterModelType = filter
  }

  function catalogueInputModalities(providerId: string, modelId: string): string[] {
    return (
      catalog.find((provider) => provider.id === providerId)?.models.find((entry) => entry.id === modelId)
        ?.inputModalities ?? []
    )
  }

  function startEdit(model: LlmConfig) {
    catalogueOutputLimitLabel = null
    editingId = model.id
    sheetOpen = true
    const opts = model.modelOptions ?? {}
    const hasOptions = Object.keys(opts).length > 0
    form = {
      modelType: resolveModelType(model.modelType, model.modelId),
      providerId: model.providerId,
      providerIsCustom: !SUPPORTED_PROVIDERS.some((p) => p.id === model.providerId),
      modelId: model.modelId,
      enabled: model.enabled,
      isSmallModel: opts.isSmallModel === true,
      ...capabilityFieldsFrom(opts, catalogueInputModalities(model.providerId, model.modelId)),
      apiKey: "",
      hasExistingKey: model.providerConfig.hasApiKey === true,
      replacingKey: false,
      baseURL: (model.providerConfig.baseURL as string) ?? "",
      apiVersion: (model.providerConfig.apiVersion as string) ?? "",
      selectedRoleIds: model.allowedRoleIds ?? [],
      pricingOverride: model.pricing !== null,
      ...overrideFieldsFrom(model.pricing),
      authType: "api_key",
      showModelOptions: hasOptions,
      maxOutputTokens: opts.maxOutputTokens?.toString() ?? "",
      temperatureMin: opts.temperatureMin?.toString() ?? "",
      temperatureMax: opts.temperatureMax?.toString() ?? "",
      temperatureDefault: opts.temperatureDefault?.toString() ?? "",
      topP: opts.topP?.toString() ?? "",
      topK: opts.topK?.toString() ?? "",
      stopSequences: Array.isArray(opts.stopSequences) ? (opts.stopSequences as string[]).join(", ") : "",
      frequencyPenalty: opts.frequencyPenalty?.toString() ?? "",
      presencePenalty: opts.presencePenalty?.toString() ?? "",
      seed: opts.seed?.toString() ?? "",
      responseFormatPolicy: (opts.responseFormatPolicy as "" | "text" | "json") ?? "",
      serviceTier: (opts.serviceTier as "" | "auto" | "default" | "flex") ?? "",
      anthropicInferenceGeo: (opts.anthropicInferenceGeo as "" | "us" | "global") ?? "",
      bedrockGeoPrefix: (opts.bedrockGeoPrefix as "" | "global" | "us" | "us-gov" | "eu" | "apac" | "au" | "ca" | "jp") ?? "",
      openaiRegion: detectOpenaiRegion((model.providerConfig.baseURL as string) ?? ""),
      bedrockRegion: (model.providerConfig.region as string) ?? "",
      mistralSafePrompt: opts.mistralSafePrompt === true ? "true" : opts.mistralSafePrompt === false ? "false" : "",
      cohereSafetyMode: (opts.cohereSafetyMode as "" | "CONTEXTUAL" | "STRICT" | "OFF") ?? "",
      ...deserializeGoogleSafety(opts.googleSafetySettings),
    }
  }

  function toggleModelRoleId(roleId: string) {
    const isSelected = form.selectedRoleIds.includes(roleId)
    form = {
      ...form,
      selectedRoleIds: isSelected
        ? form.selectedRoleIds.filter((id) => id !== roleId)
        : [...form.selectedRoleIds, roleId],
    }
  }

  function formatRoleNames(roleIds: string[]): string {
    if (!roleIds || roleIds.length === 0) return "All roles"
    const names = roleIds.map((id) => {
      const role = availableRoles.find((r) => r.id === id)
      return role?.name ?? id.slice(0, 8)
    })
    return names.join(", ")
  }

  function handleOpenaiRegionChange(regionValue: string) {
    const region = OPENAI_REGIONS.find((r) => r.value === regionValue)
    form = { ...form, openaiRegion: regionValue, baseURL: region?.url ?? "" }
  }

  function buildModelOptionsPreview(): Record<string, unknown> {
    const opts: Record<string, unknown> = {}
    if (form.maxOutputTokens) opts.maxOutputTokens = parseInt(form.maxOutputTokens)
    if (form.temperatureMin) opts.temperatureMin = parseFloat(form.temperatureMin)
    if (form.temperatureMax) opts.temperatureMax = parseFloat(form.temperatureMax)
    if (form.temperatureDefault) opts.temperatureDefault = parseFloat(form.temperatureDefault)
    if (form.topP) opts.topP = parseFloat(form.topP)
    if (form.topK) opts.topK = parseInt(form.topK)
    if (form.stopSequences.trim()) opts.stopSequences = true
    if (form.frequencyPenalty) opts.frequencyPenalty = parseFloat(form.frequencyPenalty)
    if (form.presencePenalty) opts.presencePenalty = parseFloat(form.presencePenalty)
    if (form.seed) opts.seed = parseInt(form.seed)
    if (form.responseFormatPolicy) opts.responseFormatPolicy = form.responseFormatPolicy
    if (form.serviceTier) opts.serviceTier = form.serviceTier
    if (form.anthropicInferenceGeo) opts.anthropicInferenceGeo = form.anthropicInferenceGeo
    if (form.bedrockGeoPrefix) opts.bedrockGeoPrefix = form.bedrockGeoPrefix
    if (form.mistralSafePrompt) opts.mistralSafePrompt = form.mistralSafePrompt
    if (form.cohereSafetyMode) opts.cohereSafetyMode = form.cohereSafetyMode
    const gSafety = serializeGoogleSafety(form)
    if (gSafety) opts.googleSafetySettings = true
    return opts
  }

  async function handleSave() {
    const pricingResult = buildPricingOverride(form)
    if (!pricingResult.ok) {
      addToast(pricingResult.error, "error")
      return
    }
    saving = true
    try {
      const providerConfig: ProviderConfig = {}
      if (form.apiKey) providerConfig.apiKey = form.apiKey
      if (form.baseURL) providerConfig.baseURL = form.baseURL
      if (form.apiVersion && form.providerId.toLowerCase().includes("azure")) providerConfig.apiVersion = form.apiVersion

      if (form.providerId.toLowerCase().includes("bedrock")) {
        if (form.bedrockRegion) providerConfig.region = form.bedrockRegion
      }

      const url = editingId ? `/api/v1/models/${editingId}` : "/api/v1/models"
      const method = editingId ? "PATCH" : "POST"

      const pricing = pricingResult.pricing

      const modelOptions = modelOptionsFromForm(form, canUseAdvancedModelConfig)

      const response = await consoleFetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          providerId: form.providerId,
          modelId: form.modelId,
          modelType: form.modelType,
          enabled: form.enabled,
          providerConfig,
          allowedRoleIds: form.selectedRoleIds,
          pricing,
          modelOptions,
        }),
      })

      if (!response.ok) {
        const err = await response.json().catch(() => ({ error: "Save failed" }))
        addToast(errorMessageOf(err, "Save failed"), "error")
        return
      }

      addToast(editingId ? "Model updated." : "Model created.")
      notifyGettingStartedChanged({ source: "task" })
      resetForm()
      loading = true
      await loadModels()
    } catch {
      addToast("Failed to save model.", "error")
    } finally {
      saving = false
    }
  }

  async function handleDelete(id: string) {
    try {
      const response = await consoleFetch(`/api/v1/models/${id}`, {
        method: "DELETE",
      })
      if (response.ok) {
        models = models.filter((m) => m.id !== id)
        addToast("Model deleted.")
        notifyGettingStartedChanged({ source: "task" })
      }
    } catch {
      addToast("Failed to delete model.", "error")
    }
  }

  async function handleToggle(model: LlmConfig) {
    try {
      const response = await consoleFetch(`/api/v1/models/${model.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: !model.enabled }),
      })
      if (response.ok) {
        models = models.map((m) => m.id === model.id ? { ...m, enabled: !m.enabled } : m)
        notifyGettingStartedChanged({ source: "task" })
      }
    } catch {
      addToast("Failed to toggle model.", "error")
    }
  }
</script>

<svelte:head>
  <title>Models - {page.data.branding?.appName ?? "Admin Console"}</title>
</svelte:head>

<div class="space-y-6">
  <PageHeader
    title="Model Catalog"
    description="Configure model providers and credentials for agents and platform services. API keys set here are distributed to enterprise agents."
  >
    {#snippet actions()}
      <button class="icon-btn order-last" onclick={() => { showHelp = true }} aria-label="Help" title="How to configure models">
        <CircleHelp class="h-4 w-4" />
      </button>
      <button class="btn-primary flex items-center gap-2 order-[900]" onclick={() => openAddModel(filterModelType === "all" ? "llm" : filterModelType)}>
        <Plus class="h-4 w-4" /> Add Model
      </button>
    {/snippet}
  </PageHeader>
  <p class="text-sm text-[var(--ellmgate-text-secondary)]" data-testid="models-gateway-capability-status">
    {GATEWAY_ADMIN_GOVERNANCE_COPY.modelCapabilityVisibility}
  </p>

  <div class="inline-flex rounded-lg border border-[var(--ellmgate-border)] p-0.5 bg-[var(--ellmgate-background)]">
    <button
      type="button"
      class="px-3 py-1.5 text-sm font-medium rounded-md transition-colors {activeTab === 'configured' ? 'bg-[var(--ellmgate-surface)] text-[var(--ellmgate-text)] shadow-sm' : 'text-[var(--ellmgate-text-secondary)] hover:text-slate-700 dark:hover:text-slate-200'}"
      onclick={() => { activeTab = 'configured' }}
    >
      Configured models
    </button>
    <button
      type="button"
      class="px-3 py-1.5 text-sm font-medium rounded-md transition-colors {activeTab === 'catalog' ? 'bg-[var(--ellmgate-surface)] text-[var(--ellmgate-text)] shadow-sm' : 'text-[var(--ellmgate-text-secondary)] hover:text-slate-700 dark:hover:text-slate-200'}"
      onclick={() => { activeTab = 'catalog' }}
    >
      Catalog
    </button>
    <button
      type="button"
      class="px-3 py-1.5 text-sm font-medium rounded-md transition-colors {activeTab === 'market' ? 'bg-[var(--ellmgate-surface)] text-[var(--ellmgate-text)] shadow-sm' : 'text-[var(--ellmgate-text-secondary)] hover:text-slate-700 dark:hover:text-slate-200'}"
      onclick={() => { activeTab = 'market' }}
    >
      LLM Market
    </button>
  </div>

  {#if activeTab === "configured"}
  <ModelsOverviewCards {loading} {catalogChartModels} bind:catalogChartType bind:catalogChartView {filterModelType} {handleChartFilter} {providerBreakdown} {providerBreakdownMax} />
  {/if}

  <ModelEditorSheet bind:sheetOpen bind:form {editingId} {saving} {availableRoles} {visibleProviders} {isLlmModelForm} {canUseAdvancedModelConfig} {cataloguePricing} {catalogueOutputLimitLabel} {handleOpenaiRegionChange} {buildModelOptionsPreview} {toggleModelRoleId} {handleSave} />

  {#if activeTab === "configured"}
  {#if models.length > 0}
    <div class="flex flex-wrap items-center gap-3">
      <div class="relative flex-1 min-w-[180px]">
        <input
          type="search"
          placeholder="Filter by provider or model ID…"
          value={filterText}
          class="input-field pl-8 text-sm"
          oninput={(e) => { filterText = e.currentTarget.value }}
        />
        <svg class="absolute left-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400 pointer-events-none" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
          <circle cx="11" cy="11" r="8"/><path d="m21 21-4.35-4.35"/>
        </svg>
      </div>
      <select
        value={filterProvider}
        class="input-field text-sm w-auto max-w-[220px]"
        onchange={(e) => { filterProvider = e.currentTarget.value }}
      >
        <option value="">All providers</option>
        {#each filterProviderOptions as p}
          <option value={p}>{p}</option>
        {/each}
      </select>
      {#if filterText || filterProvider || filterModelType !== "all"}
        <button class="btn-ghost" onclick={() => { filterText = ""; filterProvider = ""; filterModelType = "all" }}>Clear</button>
      {/if}
      <span class="text-xs text-slate-400 ml-auto">
        {filteredModels.length} of {models.length}
      </span>
    </div>
  {/if}

  <ConfiguredModelsTable {loading} {models} {filteredModels} bind:deleteConfirmId {formatRoleNames} {handleToggle} {startEdit} />
  {/if}

  {#if deleteConfirmId}
    <ConfirmDialog
      open={true}
      title="Delete Model"
      message="Are you sure you want to delete this model configuration? Agents currently using it will lose access."
      confirmLabel="Delete"
      onconfirm={() => {
        if (deleteConfirmId) {
          handleDelete(deleteConfirmId)
          deleteConfirmId = null
        }
      }}
      oncancel={() => { deleteConfirmId = null }}
    />
  {/if}

  {#if activeTab === "catalog"}
  <ModelCatalogBrowser {catalog} {filteredCatalog} {catalogResultCount} {catalogLoading} {catalogError} {catalogRefreshing} {flippingKey} bind:catalogSearch bind:catalogProviderFilter bind:catalogCapability {isModelConfigured} {formatTokenLimit} {refreshCatalog} {selectFromCatalog} />
  {/if}

  {#if activeTab === "market"}
    <MarketIntelligencePanel />
  {/if}
</div>

<ModelsHelpSheet bind:open={showHelp} />

{#if sheetOpen}
  <div
    class="key-tracker fixed top-[var(--app-inset)] z-[45] hidden max-h-[calc(100dvh-2*var(--app-inset))] w-60 flex-col overflow-hidden rounded-l-[var(--app-panel-radius)] border border-r-0 border-[var(--ellmgate-border)] bg-[var(--ellmgate-surface)] shadow-2xl lg:flex"
    class:tracker-open={trackerOpen}
    style="right: calc(var(--app-inset) + min(36rem, 100vw - 2 * var(--app-inset)) - 0.5rem)"
    aria-label="Provider configuration status"
    aria-hidden={!trackerOpen}
  >
    <div class="border-b border-[var(--ellmgate-border)] px-4 py-3">
      <h3 class="text-sm font-semibold text-[var(--ellmgate-text)]">Providers</h3>
      <p class="text-[11px] text-[var(--ellmgate-text-secondary)]">Green when configured</p>
    </div>
    <div class="min-h-0 flex-1 space-y-0.5 overflow-y-auto p-2">
      {#each providerKeyStatus as p (p.id)}
        <div class="flex items-center gap-2 rounded-md px-2 py-1.5 {p.id === form.providerId ? 'bg-[color-mix(in_srgb,var(--ellmgate-primary)_8%,transparent)]' : ''}">
          {#if PROVIDER_ACCENTS[p.id]}
            <span class="provider-chip h-5 w-5 shrink-0" style="--accent: {providerAccent(p.id)}">
              <IntegrationLogo src={`/assets/providers/${p.id}.svg`} color="var(--accent)" class="h-3 w-3" />
            </span>
          {:else}
            <span class="h-5 w-5 shrink-0"></span>
          {/if}
          <span class="min-w-0 flex-1 truncate text-xs text-[var(--ellmgate-text)]">{p.label}</span>
          {#if p.configured}
            <CircleCheck class="h-4 w-4 shrink-0 text-emerald-500" />
          {:else}
            <Circle class="h-4 w-4 shrink-0 text-[var(--ellmgate-text-secondary)]" />
          {/if}
        </div>
      {/each}
    </div>
  </div>
  <button
    type="button"
    class="sidebar-toggle-tab hidden lg:block"
    style="right: calc(var(--app-inset) + min(36rem, 100vw - 2 * var(--app-inset)) - 0.5rem); z-index: 51;"
    onclick={() => { trackerOpen = !trackerOpen }}
    aria-label={trackerOpen ? "Hide provider tracker" : "Show provider tracker"}
    title={trackerOpen ? "Hide provider tracker" : "Show provider tracker"}
  ></button>
{/if}

<style>
  .provider-chip {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    border-radius: 0.5rem;
    background: color-mix(in srgb, var(--accent) 12%, transparent);
    box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--accent) 22%, transparent);
  }
  .key-tracker {
    transform: translateX(105%);
    transition: transform 0.3s ease-out;
  }
  .key-tracker.tracker-open {
    transform: translateX(0);
  }
</style>
