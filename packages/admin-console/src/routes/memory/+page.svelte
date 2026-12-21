<script lang="ts">
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { errorMessageOf } from "@vindcom/platform-core/http/error-body"
  import PageHeader from "#lib/components/PageHeader.svelte"
  import PanelSkeleton from "#lib/components/PanelSkeleton.svelte"
  import Toggle from "#lib/components/Toggle.svelte"
  import ConfirmDialog from "#lib/components/ConfirmDialog.svelte"
  import SettingRow from "#lib/components/settings/SettingRow.svelte"
  import SettingsSaveBar from "#lib/components/settings/SettingsSaveBar.svelte"
  import ContextSessionsHelpSheet from "#lib/components/context-sessions/ContextSessionsHelpSheet.svelte"
  import WorkspaceMemorySection from "#lib/components/context-sessions/WorkspaceMemorySection.svelte"
  import { onMount } from "svelte"
  import { beforeNavigate } from "$app/navigation"
  import { page } from "$app/state"
  import { addToast } from "#lib/stores/toast.svelte.ts"
  import { CircleHelp } from "@lucide/svelte"
  import { MemoryConfig } from "@vindcom/platform-core/schemas/memory-config"
  import {
    INITIAL_FORM,
    SETTING_COPY,
    buildRequest,
    formErrors,
    formFromSettings,
    gatewayRetentionConfirmationMessage,
    needsGatewayRetentionConfirmation,
    requestedGatewayRetention,
    isFormValid,
    modelFromKey,
    modelOptions,
    type CatalogueModel,
    type ContextSessionsForm,
  } from "#lib/components/context-sessions/context-sessions-form.ts"
  import {
    CONTEXT_SECTIONS,
    SAVE_GROUP_NOTE,
    invalidContextSections,
    isSaveGroupDirty,
    saveBlockedMessage,
    sectionById,
    unsavedSections,
    type ContextSectionId,
  } from "#lib/components/context-sessions/context-sessions-sections.ts"

  let form: ContextSessionsForm = $state(INITIAL_FORM)
  let savedForm: ContextSessionsForm = $state(INITIAL_FORM)
  let savedModel: MemoryConfig.ModelRef | null = $state(null)
  let savedGatewayRetention: number | null = $state(null)
  let confirmRetentionOpen = $state(false)
  let catalogue: CatalogueModel[] = $state([])
  let loading = $state(true)
  let saving = $state(false)
  let showHelp = $state(false)
  let section: ContextSectionId = $state("compaction")
  let workspaceMemoryDirty = $state(false)

  const errors = $derived(formErrors(form))
  const canSave = $derived(!saving && isFormValid(form))
  const options = $derived(modelOptions(catalogue, savedModel ?? modelFromKey(form.modelKey)))
  const active = $derived(sectionById(section))
  const unsaved = $derived(unsavedSections({ saved: savedForm, current: form }, workspaceMemoryDirty))
  const contextDirty = $derived(isSaveGroupDirty(unsaved, "context"))
  const invalidSections = $derived(invalidContextSections(errors))

  beforeNavigate((navigation) => {
    if (navigation.to?.url.pathname === page.url.pathname && !navigation.willUnload) return
    if (!contextDirty && !workspaceMemoryDirty) return
    if (navigation.type === "leave" || !window.confirm("Discard unsaved context and session settings?")) navigation.cancel()
  })

  function applySettings(data: unknown) {
    const settings = MemoryConfig.Settings.parse(data)
    form = formFromSettings(settings)
    savedForm = form
    savedModel = settings.compactionModel
    savedGatewayRetention = settings.gatewaySessionRetentionDays
  }

  function update(patch: Partial<ContextSessionsForm>) {
    form = { ...form, ...patch }
  }

  async function loadCatalogue() {
    try {
      const response = await consoleFetch("/api/v1/models")
      if (!response.ok) return
      const body = await response.json()
      catalogue = Array.isArray(body.data) ? body.data : []
    } catch {
      catalogue = []
    }
  }

  onMount(async () => {
    try {
      const [response] = await Promise.all([consoleFetch("/api/v1/memory"), loadCatalogue()])
      if (response.ok) {
        const body = await response.json()
        if (body.data) applySettings(body.data)
      } else if (response.status === 403) {
        addToast("Administrator access is required to view context and session settings.", "error")
      } else {
        addToast("Failed to load context and session settings.", "error")
      }
    } catch {
      addToast("Failed to load context and session settings.", "error")
    } finally {
      loading = false
    }
  })

  function handleSave() {
    if (!canSave) return
    if (needsGatewayRetentionConfirmation(savedGatewayRetention, form)) {
      confirmRetentionOpen = true
      return
    }
    void saveSettings(false)
  }

  async function saveSettings(gatewayRetentionConfirmed: boolean) {
    if (!canSave) return
    saving = true
    try {
      const response = await consoleFetch("/api/v1/memory", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(buildRequest(form, gatewayRetentionConfirmed)),
      })
      if (response.ok) {
        const body = await response.json()
        applySettings(body.data)
        addToast("Context and session settings saved.")
      } else {
        const body = await response.json().catch(() => null)
        addToast(errorMessageOf(body, "Failed to save context and session settings."), "error")
      }
    } catch {
      addToast("Failed to save context and session settings.", "error")
    } finally {
      saving = false
    }
  }
</script>

{#snippet contextSaveBar()}
  <SettingsSaveBar
    note={SAVE_GROUP_NOTE.context}
    problem={saveBlockedMessage(invalidSections)}
    label="Save settings"
    dirty={contextDirty}
    {saving}
    disabled={!canSave}
    testId="context-sessions-save"
    onsave={handleSave}
  />
{/snippet}

{#snippet daysInput(id: string, value: string, invalid: boolean, describedBy: string, oninput: (value: string) => void)}
  <div class="flex items-center gap-2">
    <input
      {id}
      class="input-field w-28"
      inputmode="numeric"
      placeholder="Keep"
      {value}
      oninput={(event) => oninput(event.currentTarget.value)}
      aria-invalid={invalid}
      aria-describedby={describedBy}
    />
    <span class="text-sm text-[var(--ellmgate-text-secondary)]">days</span>
  </div>
{/snippet}

<svelte:head>
  <title>Context and sessions - {page.data.branding?.appName ?? "Admin Console"}</title>
</svelte:head>

<div class="w-full space-y-6 pb-6">
  <PageHeader
    title="Context and sessions"
    description="How conversations stay within each model's context window, how long they are kept, and what agents may remember."
  >
    {#snippet actions()}
      <button class="icon-btn" onclick={() => { showHelp = true }} aria-label="Help" title="How context and session settings work">
        <CircleHelp class="h-4 w-4" />
      </button>
    {/snippet}
  </PageHeader>

  {#if loading}
    <PanelSkeleton />
  {:else}
    <div class="grid items-start gap-8 lg:grid-cols-[13rem_minmax(0,1fr)] animate-fade-in">
      <nav aria-label="Context and session sections" class="section-nav">
        {#each CONTEXT_SECTIONS as item (item.id)}
          <button
            type="button"
            class="section-nav-item flex items-center justify-between gap-3"
            aria-current={section === item.id ? "page" : undefined}
            onclick={() => { section = item.id }}
          >
            {item.label}
            {#if invalidSections.includes(item.id)}
              <span class="status-dot" data-tone="red" aria-hidden="true"></span>
              <span class="sr-only">(has a setting to fix)</span>
            {:else if unsaved[item.id]}
              <span class="status-dot" data-tone="amber" aria-hidden="true"></span>
              <span class="sr-only">(unsaved changes)</span>
            {/if}
          </button>
        {/each}
      </nav>

      <div class="min-w-0 space-y-4">
        <div>
          <h2 class="text-lg font-semibold text-[var(--ellmgate-text)]">{active.label}</h2>
          <p class="mt-1 max-w-3xl text-sm text-[var(--ellmgate-text-secondary)]">{active.description}</p>
        </div>

        <section class="card" aria-label="Compaction" hidden={section !== "compaction"}>
          <SettingRow
            id="context-auto-compaction"
            layout="inline"
            copy={SETTING_COPY.autoCompaction}
            scope={SETTING_COPY.autoCompaction.appliesTo}
            scopeTestId="applies-to-autoCompaction"
          >
            {#snippet control(describedBy)}
              <Toggle
                id="context-auto-compaction"
                describedby={describedBy}
                checked={form.autoCompaction}
                label={SETTING_COPY.autoCompaction.label}
                onchange={(checked) => update({ autoCompaction: checked })}
              />
            {/snippet}
          </SettingRow>

          <SettingRow
            id="context-threshold"
            copy={SETTING_COPY.compactionThresholdPercent}
            scope={SETTING_COPY.compactionThresholdPercent.appliesTo}
            scopeTestId="applies-to-compactionThresholdPercent"
            error={errors.threshold}
          >
            {#snippet control(describedBy)}
              <div class="flex items-center gap-2">
                <input
                  id="context-threshold"
                  class="input-field w-28"
                  inputmode="numeric"
                  placeholder="Built-in"
                  value={form.thresholdInput}
                  oninput={(event) => update({ thresholdInput: event.currentTarget.value })}
                  aria-invalid={errors.threshold !== null}
                  aria-describedby={describedBy}
                />
                <span class="text-sm text-[var(--ellmgate-text-secondary)]">%</span>
              </div>
            {/snippet}
          </SettingRow>

          <SettingRow
            id="context-compaction-model"
            copy={SETTING_COPY.compactionModel}
            scope={SETTING_COPY.compactionModel.appliesTo}
            scopeTestId="applies-to-compactionModel"
          >
            {#snippet control(describedBy)}
              <select
                id="context-compaction-model"
                class="select-field w-full max-w-md"
                value={form.modelKey}
                onchange={(event) => update({ modelKey: event.currentTarget.value })}
                aria-describedby={describedBy}
              >
                {#each options as option (option.key)}
                  <option value={option.key}>{option.label}</option>
                {/each}
              </select>
            {/snippet}
          </SettingRow>

          <SettingRow
            id="context-output-pruning"
            layout="inline"
            copy={SETTING_COPY.outputPruning}
            scope={SETTING_COPY.outputPruning.appliesTo}
            scopeTestId="applies-to-outputPruning"
          >
            {#snippet control(describedBy)}
              <Toggle
                id="context-output-pruning"
                describedby={describedBy}
                checked={form.outputPruning}
                label={SETTING_COPY.outputPruning.label}
                onchange={(checked) => update({ outputPruning: checked })}
              />
            {/snippet}
          </SettingRow>

          {@render contextSaveBar()}
        </section>

        <section class="card" aria-label="Session lifecycle" hidden={section !== "lifecycle"}>
          <SettingRow
            id="context-local-retention"
            copy={SETTING_COPY.localSessionRetentionDays}
            scope={SETTING_COPY.localSessionRetentionDays.appliesTo}
            scopeTestId="applies-to-localSessionRetentionDays"
            error={errors.localRetention}
          >
            {#snippet control(describedBy)}
              {@render daysInput("context-local-retention", form.localRetentionInput, errors.localRetention !== null, describedBy, (value) => update({ localRetentionInput: value }))}
            {/snippet}
          </SettingRow>

          <SettingRow
            id="context-gateway-retention"
            copy={SETTING_COPY.gatewaySessionRetentionDays}
            scope={SETTING_COPY.gatewaySessionRetentionDays.appliesTo}
            scopeTestId="applies-to-gatewaySessionRetentionDays"
            error={errors.gatewayRetention}
          >
            {#snippet control(describedBy)}
              {@render daysInput("context-gateway-retention", form.gatewayRetentionInput, errors.gatewayRetention !== null, describedBy, (value) => update({ gatewayRetentionInput: value }))}
            {/snippet}
          </SettingRow>

          {@render contextSaveBar()}
        </section>

        <section class="space-y-4" aria-label="Workspace memory" hidden={section !== "workspace-memory"}>
          <WorkspaceMemorySection bind:dirty={workspaceMemoryDirty} />
        </section>
      </div>
    </div>
  {/if}
</div>

<ConfirmDialog
  bind:open={confirmRetentionOpen}
  title="Delete older web app conversations?"
  message={gatewayRetentionConfirmationMessage(requestedGatewayRetention(form) ?? 0)}
  confirmLabel="Delete and save"
  variant="danger"
  onconfirm={() => void saveSettings(true)}
/>

<ContextSessionsHelpSheet bind:open={showHelp} />
