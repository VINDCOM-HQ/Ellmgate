<script lang="ts">
  import { onMount } from "svelte"
  import { beforeNavigate, goto } from "$app/navigation"
  import { page } from "$app/state"
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { errorMessageOf } from "@vindcom/platform-core/http/error-body"
  import { resolveModelType } from "@vindcom/platform-core/schemas/llm-config"
  import { isEmbeddingCatalogProvider } from "#lib/model-catalog-utils.ts"
  import { addToast } from "#lib/stores/toast.svelte.ts"
  import { notifyGettingStartedChanged } from "#lib/getting-started/events.ts"
  import ModelFormFields from "./ModelFormFields.svelte"
  import {
    SUPPORTED_PROVIDERS,
    DEFAULT_FORM,
    OPENAI_REGIONS,
    deserializeGoogleSafety,
    serializeGoogleSafety,
    detectOpenaiRegion,
    buildPricingOverride,
    cataloguePricingStateFrom,
    overrideFieldsFrom,
    capabilityFieldsFrom,
    type CataloguePricingState,
    type CatalogProvider,
    type LlmConfig,
    type ModelForm,
    type ProviderConfig,
    type RoleSummary,
  } from "./models-form-utils"
  import { modelOptionsFromForm } from "./model-options-payload"

  let { modelId = null }: { modelId?: string | null } = $props()
  let editingId = $state<string | null>(null)
  let form = $state<ModelForm>({ ...DEFAULT_FORM })
  let availableRoles = $state<RoleSummary[]>([])
  let catalog = $state<CatalogProvider[]>([])
  let cataloguePricing = $state<CataloguePricingState>({ status: "idle" })
  let cataloguePricingRequestId = 0
  let loading = $state(true)
  let saving = $state(false)
  let loadError = $state("")
  let formError = $state("")
  let baseline = $state("")
  let checkedConnection = $state<{ config: string; status: "checking" | "reachable" | "unavailable" } | null>(null)

  const snapshot = $derived(JSON.stringify({ ...form, showModelOptions: false }))
  const dirty = $derived(!loading && !loadError && baseline !== snapshot)
  const canUseAdvancedModelConfig = $derived(page.data.licenseFeatureAccess?.customModels === "available")
  const visibleProviders = $derived(form.modelType === "embedding" ? SUPPORTED_PROVIDERS.filter((provider) => isEmbeddingCatalogProvider(provider.id)) : SUPPORTED_PROVIDERS)
  const isLlmModelForm = $derived(form.modelType === "llm")
  beforeNavigate((navigation) => {
    if (saving) { navigation.cancel(); return }
    if (navigation.to?.url.pathname === page.url.pathname && !navigation.willUnload) return
    if (!dirty) return
    if (navigation.type === "leave" || !window.confirm("Discard unsaved model settings?")) navigation.cancel()
  })
  async function loadData() {
    loading = true
    loadError = ""
    try {
      const [rolesRes, catalogRes, modelRes] = await Promise.all([
        consoleFetch("/api/v1/roles"), consoleFetch("/api/v1/model-catalog"),
        modelId ? consoleFetch(`/api/v1/models/${encodeURIComponent(modelId)}`) : Promise.resolve(null),
      ])
      if (!rolesRes.ok || (modelRes && !modelRes.ok)) throw new Error("load")
      availableRoles = (await rolesRes.json()).data ?? []
      catalog = catalogRes.ok ? (await catalogRes.json()).data ?? [] : []
      if (modelRes) startEdit((await modelRes.json()).data)
      else {
        form = { ...DEFAULT_FORM, modelType: page.url.searchParams.get("type") === "embedding" ? "embedding" : "llm" }
      }
      baseline = snapshot
    } catch {
      loadError = "Model settings could not be loaded. Retry before making changes."
    } finally {
      loading = false
    }
  }
  onMount(loadData)
  const pricingLookupKey = $derived(loading ? "" : `${form.providerId.trim()}\u0000${form.modelId.trim()}`)
  $effect(() => {
    const [providerId = "", selectedModelId = ""] = pricingLookupKey.split("\u0000")
    if (!providerId || !selectedModelId) {
      cataloguePricingRequestId += 1
      cataloguePricing = { status: "idle" }
      return
    }
    const timer = setTimeout(() => void loadCataloguePricing(providerId, selectedModelId), 300)
    return () => clearTimeout(timer)
  })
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

  function catalogueInputModalities(providerId: string, modelId: string): string[] {
    return (
      catalog.find((provider) => provider.id === providerId)?.models.find((entry) => entry.id === modelId)
        ?.inputModalities ?? []
    )
  }

  function startEdit(model: LlmConfig) {
    editingId = model.id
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
      ollamaTransport: model.providerConfig.ollamaTransport === "native" ? "native" : "openai-compatible",
      ollamaContextTokens: model.providerConfig.ollamaContextTokens?.toString() ?? "",
      ollamaCaPem: "",
      ollamaCaConfigured: model.providerConfig.hasOllamaCa === true,
      usePrivateOllamaCa: model.providerConfig.hasOllamaCa === true,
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

  async function checkOllamaConnection() {
    if (!editingId || dirty || !form.enabled || checkedConnection?.status === "checking") return
    const config = snapshot
    checkedConnection = { config, status: "checking" }
    try {
      const response = await consoleFetch(`/api/v1/models/${encodeURIComponent(editingId)}/connection-check`, { method: "POST" })
      const result = response.ok ? await response.json() : null
      checkedConnection = { config, status: result?.data?.status === "reachable" ? "reachable" : "unavailable" }
    } catch {
      checkedConnection = { config, status: "unavailable" }
    }
  }

  async function handleSave() {
    const pricingResult = buildPricingOverride(form)
    if (!pricingResult.ok) {
      formError = pricingResult.error
      return
    }
    if (form.providerId === "ollama" && form.usePrivateOllamaCa && !form.ollamaCaConfigured && !form.ollamaCaPem.trim()) {
      formError = "Paste the public CA certificate or select standard trust."
      return
    }
    if (saving) return
    formError = ""
    saving = true
    try {
      const providerConfig: ProviderConfig = {}
      if (form.apiKey) providerConfig.apiKey = form.apiKey
      if (form.baseURL) providerConfig.baseURL = form.baseURL.trim()
      if (form.providerId === "ollama") {
        providerConfig.ollamaTransport = form.ollamaTransport
        providerConfig.ollamaContextTokens =
          form.ollamaTransport === "native" && form.ollamaContextTokens ? Number(form.ollamaContextTokens) : null
        if (!form.usePrivateOllamaCa) providerConfig.ollamaCaPem = null
        else if (form.ollamaCaPem.trim()) providerConfig.ollamaCaPem = form.ollamaCaPem.trim()
      }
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
        formError = errorMessageOf(err, "Save failed")
        return
      }

      addToast(editingId ? "Model updated." : "Model created.")
      notifyGettingStartedChanged({ source: "task" })
      baseline = snapshot
      saving = false
      await goto("/models")
    } catch {
      formError = "Failed to save model. Your changes have been kept."
    } finally {
      saving = false
    }
  }

</script>
<svelte:head><title>{modelId ? "Edit model" : "Create model"} - {page.data.branding?.appName ?? "Admin Console"}</title></svelte:head>
<div class="mx-auto w-full max-w-6xl space-y-8 pb-6">
  <header class="space-y-3">
    <nav aria-label="Breadcrumb" class="flex flex-wrap items-center gap-2 text-sm text-[var(--muted-foreground)]"><a href="/models" class="underline underline-offset-4">Back</a><span aria-hidden="true">/</span><span aria-current="page">{modelId ? "Edit model" : "Create model"}</span></nav>
    <h1 class="text-2xl font-semibold">{modelId ? "Edit model" : "Create model"}</h1>
    <p class="text-sm text-[var(--muted-foreground)]">Configure the provider connection, model capabilities, pricing and access.</p>
    {#if dirty}<p role="status" class="text-sm text-[var(--muted-foreground)]">Unsaved changes</p>{/if}
  </header>
  {#if loading}<p role="status">Loading model settings…</p>
  {:else if loadError}<div role="alert" class="card space-y-4 p-6"><p>{loadError}</p><button class="btn-secondary" onclick={loadData}>Retry</button><a href="/models" class="btn-ghost">Back to models</a></div>
  {:else}
    {#if form.providerId === "ollama" && editingId}
      <section class="card flex flex-wrap items-center gap-3 p-4" aria-label="Ollama connection">
        <button type="button" class="btn-secondary" onclick={checkOllamaConnection}
          disabled={dirty || !form.enabled || checkedConnection?.status === "checking"}>Test Gateway connection</button>
        <span role="status" class="text-sm text-[var(--muted-foreground)]">
          {#if dirty || !form.enabled}
            Save an enabled model to test its connection.
          {:else if checkedConnection?.config === snapshot}
            {#if checkedConnection.status === "checking"}Checking the saved connection…
            {:else if checkedConnection.status === "reachable"}Gateway reached the configured Ollama model.
            {:else}Gateway couldn’t verify this model. Check the proxy URL, bearer token, CA and model tag.{/if}
          {:else}
            Checks access to the saved model without running inference.
          {/if}
        </span>
      </section>
    {/if}
    <ModelFormFields bind:form {editingId} {saving} {formError} {availableRoles} {visibleProviders} {isLlmModelForm} {canUseAdvancedModelConfig} {cataloguePricing} {handleOpenaiRegionChange} {buildModelOptionsPreview} {toggleModelRoleId} {handleSave} />
  {/if}
</div>
