<script lang="ts">
  import ConfiguredModelsTable from "./ConfiguredModelsTable.svelte"
  import ModelsOverviewCards from "./ModelsOverviewCards.svelte"
  import { goto } from "$app/navigation"
  import { consoleFetch } from "#lib/console-fetch.ts"
  import ModelsHelpSheet from "#lib/components/models/ModelsHelpSheet.svelte"
  import { onMount } from "svelte"
  import { page } from "$app/state"
  import PageHeader from "#lib/components/PageHeader.svelte"
  import ConfirmDialog from "#lib/components/ConfirmDialog.svelte"
  import FilterBar from "#lib/components/filters/FilterBar.svelte"
  import FilterMenu from "#lib/components/filters/FilterMenu.svelte"
  import FilterSearch from "#lib/components/filters/FilterSearch.svelte"
  import { addToast } from "#lib/stores/toast.svelte.ts"
  import { Plus, CircleHelp } from "@lucide/svelte"
  import type { ModelType } from "@vindcom/platform-core/schemas/llm-config"
  import { resolveModelType } from "@vindcom/platform-core/schemas/llm-config"
  import {
    MODEL_CATALOG_CARDS,
    matchesCatalogFilter,
    type ModelCatalogFilter,
  } from "#lib/model-catalog-utils.ts"
  import { SUPPORTED_PROVIDERS, type LlmConfig, type RoleSummary } from "./models-form-utils"
  import { GATEWAY_ADMIN_GOVERNANCE_COPY } from "#lib/utils/gateway-admin-governance.ts"
  import { notifyGettingStartedChanged } from "#lib/getting-started/events.ts"
  import EditionLimitNote from "#lib/components/edition/EditionLimitNote.svelte"
  import { loadEditionLimit, pausedSet } from "#lib/edition-limit-client.ts"
  import { editionLimitView, type EditionLimitUsage } from "#lib/edition-limits.ts"

  let models: LlmConfig[] = $state([])
  let availableRoles: RoleSummary[] = $state([])
  let loading = $state(true)
  let loadError = $state("")
  let pendingModelId = $state<string | null>(null)
  const canManage = $derived(page.data.permissionFlags?.manage_ai === true)
  let filterText = $state("")
  let filterProvider = $state("")
  let filterModelType = $state<ModelCatalogFilter>("all")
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
  const providerMenuOptions = $derived([
    { value: "", label: "Any provider" },
    ...filterProviderOptions.map((providerId) => ({ value: providerId, label: PROVIDER_LABELS.get(providerId) ?? providerId })),
  ])
  const modelTypeMenuOptions: ReadonlyArray<{ value: ModelCatalogFilter; label: string }> = MODEL_CATALOG_CARDS
    .filter((entry) => entry.selectable)
    .map((entry) => ({ value: entry.id, label: entry.id === "all" ? "Any type" : entry.label }))
  const activeFilterCount = $derived(
    (filterText.trim() ? 1 : 0) + (filterProvider ? 1 : 0) + (filterModelType !== "all" ? 1 : 0),
  )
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
  let editionLimit = $state<EditionLimitUsage | null>(null)
  const limitView = $derived(editionLimitView(editionLimit))
  const pausedModelIds = $derived(pausedSet(editionLimit))
  let deleteConfirmId: string | null = $state(null)
  let showHelp = $state(false)

  function clearFilters(): void {
    filterText = ""
    filterProvider = ""
    filterModelType = "all"
  }

  async function loadModels() {
    loading = true
    loadError = ""
    try {
      const response = await consoleFetch("/api/v1/models")
      if (!response.ok) throw new Error("load")
      models = (await response.json()).data ?? []
    } catch {
      loadError = "Models could not be loaded. Retry to see the current configuration."
    } finally {
      loading = false
    }
  }

  async function refreshEditionLimit() {
    editionLimit = await loadEditionLimit(consoleFetch, "models")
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

  onMount(async () => {
    const typeParam = page.url.searchParams.get("type")
    if (typeParam === "all") {
      filterModelType = "all"
    } else if (typeParam) {
      const card = MODEL_CATALOG_CARDS.find((entry) => entry.id === typeParam)
      if (card?.selectable) filterModelType = typeParam as ModelCatalogFilter
    }
    await Promise.all([loadModels(), loadRoles(), refreshEditionLimit()])
  })

  function openAddModel(modelType: ModelType = "llm") {
    void goto(`/models/new?type=${modelType}`)
  }

  function handleChartFilter(filter: ModelCatalogFilter) {
    if (filter !== "all") {
      const card = MODEL_CATALOG_CARDS.find((entry) => entry.id === filter)
      if (!card?.selectable) return
    }
    filterModelType = filter
  }

  function formatRoleNames(roleIds: string[]): string {
    if (!roleIds || roleIds.length === 0) return "All roles"
    const names = roleIds.map((id) => {
      const role = availableRoles.find((r) => r.id === id)
      return role?.name ?? id.slice(0, 8)
    })
    return names.join(", ")
  }

  async function handleDelete(id: string) {
    try {
      const response = await consoleFetch(`/api/v1/models/${id}`, {
        method: "DELETE",
      })
      if (!response.ok) throw new Error("delete")
      {
        models = models.filter((m) => m.id !== id)
        addToast("Model deleted.")
        notifyGettingStartedChanged({ source: "task" })
        await refreshEditionLimit()
      }
    } catch {
      addToast("Failed to delete model.", "error")
    }
  }

  async function handleToggle(model: LlmConfig) {
    if (pendingModelId) return
    pendingModelId = model.id
    try {
      const response = await consoleFetch(`/api/v1/models/${model.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: !model.enabled }),
      })
      if (!response.ok) throw new Error("toggle")
      {
        models = models.map((m) => m.id === model.id ? { ...m, enabled: !m.enabled } : m)
        notifyGettingStartedChanged({ source: "task" })
      }
    } catch {
      addToast("Failed to toggle model.", "error")
    } finally {
      pendingModelId = null
    }
  }
</script>

<svelte:head>
  <title>Model Catalog - {page.data.branding?.appName ?? "Admin Console"}</title>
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
      {#if canManage}<button class="btn-primary flex items-center gap-2 order-[900]" disabled={limitView.addLocked} title={limitView.lockedLine ?? undefined} onclick={() => openAddModel(filterModelType === "all" ? "llm" : filterModelType)}>
        <Plus class="h-4 w-4" /> Add Model
      </button>{/if}
    {/snippet}
  </PageHeader>
  <p class="text-sm text-[var(--ellmgate-text-secondary)]" data-testid="models-gateway-capability-status">
    {GATEWAY_ADMIN_GOVERNANCE_COPY.modelCapabilityVisibility}
  </p>
  <EditionLimitNote usage={editionLimit} />

  <div class="grid gap-4 sm:grid-cols-3">
    <div class="card flex items-center justify-between gap-3 px-4 py-3"><p class="text-sm text-[var(--muted-foreground)]">Configured models</p><p class="text-lg font-semibold tabular-nums">{loading ? "—" : models.length}</p></div>
    <div class="card flex items-center justify-between gap-3 px-4 py-3"><p class="text-sm text-[var(--muted-foreground)]">Enabled</p><p class="text-lg font-semibold tabular-nums">{loading ? "—" : models.filter((model) => model.enabled).length}</p></div>
    <div class="card flex items-center justify-between gap-3 px-4 py-3"><p class="text-sm text-[var(--muted-foreground)]">Providers</p><p class="text-lg font-semibold tabular-nums">{loading ? "—" : filterProviderOptions.length}</p></div>
  </div>
  <ModelsOverviewCards {loading} {catalogChartModels} {filterModelType} {handleChartFilter} {providerBreakdown} />
  {#if loadError}<div role="alert" class="card flex flex-wrap items-center gap-4 p-4"><p>{loadError}</p><button class="btn-secondary" onclick={loadModels}>Retry</button></div>{/if}
  {#if models.length > 0}
    <FilterBar
      shown={filteredModels.length}
      total={models.length}
      noun={{ one: "model", many: "models" }}
      activeCount={activeFilterCount}
      onClear={clearFilters}
    >
      {#snippet search()}
        <FilterSearch bind:value={filterText} placeholder="Search provider or model ID" label="Search configured models" />
      {/snippet}
      {#snippet filters()}
        <FilterMenu
          label="Provider"
          bind:value={filterProvider}
          options={providerMenuOptions}
          defaultValue=""
          searchable={filterProviderOptions.length > 6}
        />
        <FilterMenu label="Type" bind:value={filterModelType} options={modelTypeMenuOptions} defaultValue="all" />
      {/snippet}
    </FilterBar>
  {/if}

  <ConfiguredModelsTable {loading} {models} {filteredModels} bind:deleteConfirmId {formatRoleNames} {handleToggle} {canManage} {pendingModelId} pausedIds={pausedModelIds} pausedLimit={editionLimit?.limit ?? null} />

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


</div>

<ModelsHelpSheet bind:open={showHelp} />
