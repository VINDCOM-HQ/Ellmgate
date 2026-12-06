<script lang="ts">
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { errorMessageOf } from "@vindcom/platform-core/http/error-body"
  import PanelSkeleton from "#lib/components/PanelSkeleton.svelte"
  import Sheet from "#lib/components/Sheet.svelte"
  import Toggle from "#lib/components/Toggle.svelte"
  import ConfirmDialog from "#lib/components/ConfirmDialog.svelte"
  import WorkspaceMemoryCard from "#lib/components/context-sessions/WorkspaceMemoryCard.svelte"
  import { onMount } from "svelte"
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
    type SettingKey,
  } from "#lib/components/context-sessions/context-sessions-form.ts"

  let form: ContextSessionsForm = $state(INITIAL_FORM)
  let savedModel: MemoryConfig.ModelRef | null = $state(null)
  let savedGatewayRetention: number | null = $state(null)
  let confirmRetentionOpen = $state(false)
  let catalogue: CatalogueModel[] = $state([])
  let loading = $state(true)
  let saving = $state(false)
  let showHelp = $state(false)

  const errors = $derived(formErrors(form))
  const canSave = $derived(!saving && isFormValid(form))
  const options = $derived(modelOptions(catalogue, savedModel ?? modelFromKey(form.modelKey)))

  function applySettings(data: unknown) {
    const settings = MemoryConfig.Settings.parse(data)
    form = formFromSettings(settings)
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

{#snippet scopeChip(key: SettingKey)}
  <span class="badge badge-blue whitespace-nowrap" data-testid="applies-to-{key}">{SETTING_COPY[key].appliesTo}</span>
{/snippet}

{#snippet settingHeading(key: SettingKey, forId?: string)}
  <div class="flex flex-wrap items-center gap-2">
    {#if forId}
      <label for={forId} class="text-sm font-medium text-[var(--ellmgate-text)]">{SETTING_COPY[key].label}</label>
    {:else}
      <span class="text-sm font-medium text-[var(--ellmgate-text)]">{SETTING_COPY[key].label}</span>
    {/if}
    {@render scopeChip(key)}
  </div>
  <p class="text-xs text-[var(--ellmgate-text-secondary)] mt-1 max-w-3xl">{SETTING_COPY[key].help}</p>
{/snippet}

{#snippet fieldError(message: string | null, id: string)}
  {#if message}
    <p id={id} class="text-xs text-[var(--ellmgate-error)] mt-1">{message}</p>
  {/if}
{/snippet}

<svelte:head>
  <title>Context and sessions - {page.data.branding?.appName ?? "Admin Console"}</title>
</svelte:head>

<div class="space-y-6">
  <div class="flex items-start justify-between gap-4">
    <div>
      <h1 class="text-2xl font-semibold text-[var(--ellmgate-text)]">Context and sessions</h1>
      <p class="mt-1 text-sm text-[var(--ellmgate-text-secondary)]">
        Decide how conversations stay within each model's context window and how long finished conversations are kept.
      </p>
    </div>
    <button class="icon-btn" onclick={() => { showHelp = true }} aria-label="Help" title="How context and session settings work">
      <CircleHelp class="h-4 w-4" />
    </button>
  </div>

  {#if loading}
    <PanelSkeleton />
  {:else}
    <section class="card p-6 space-y-6" aria-labelledby="context-compaction-heading">
      <h2 id="context-compaction-heading" class="text-lg font-medium text-[var(--ellmgate-text)]">Compaction</h2>

      <div class="flex items-start justify-between gap-6">
        <div>{@render settingHeading("autoCompaction")}</div>
        <Toggle
          checked={form.autoCompaction}
          label={SETTING_COPY.autoCompaction.label}
          onchange={(checked) => update({ autoCompaction: checked })}
        />
      </div>

      <div>
        {@render settingHeading("compactionThresholdPercent", "context-threshold")}
        <div class="mt-2 flex items-center gap-2">
          <input
            id="context-threshold"
            class="input-field w-28"
            inputmode="numeric"
            placeholder="Built-in"
            value={form.thresholdInput}
            oninput={(event) => update({ thresholdInput: event.currentTarget.value })}
            aria-invalid={errors.threshold !== null}
            aria-describedby={errors.threshold ? "context-threshold-error" : undefined}
          />
          <span class="text-sm text-[var(--ellmgate-text-secondary)]">%</span>
        </div>
        {@render fieldError(errors.threshold, "context-threshold-error")}
      </div>

      <div>
        {@render settingHeading("compactionModel", "context-compaction-model")}
        <select
          id="context-compaction-model"
          class="select-field mt-2 w-full max-w-md"
          value={form.modelKey}
          onchange={(event) => update({ modelKey: event.currentTarget.value })}
        >
          {#each options as option (option.key)}
            <option value={option.key}>{option.label}</option>
          {/each}
        </select>
      </div>

      <div class="flex items-start justify-between gap-6">
        <div>{@render settingHeading("outputPruning")}</div>
        <Toggle
          checked={form.outputPruning}
          label={SETTING_COPY.outputPruning.label}
          onchange={(checked) => update({ outputPruning: checked })}
        />
      </div>
    </section>

    <section class="card p-6 space-y-6" aria-labelledby="context-lifecycle-heading">
      <div>
        <h2 id="context-lifecycle-heading" class="text-lg font-medium text-[var(--ellmgate-text)]">Session lifecycle</h2>
        <p class="text-sm text-[var(--ellmgate-text-secondary)] mt-0.5">Both are off until you enter a number of days.</p>
      </div>

      <div>
        {@render settingHeading("localSessionRetentionDays", "context-local-retention")}
        <div class="mt-2 flex items-center gap-2">
          <input
            id="context-local-retention"
            class="input-field w-28"
            inputmode="numeric"
            placeholder="Keep"
            value={form.localRetentionInput}
            oninput={(event) => update({ localRetentionInput: event.currentTarget.value })}
            aria-invalid={errors.localRetention !== null}
            aria-describedby={errors.localRetention ? "context-local-retention-error" : undefined}
          />
          <span class="text-sm text-[var(--ellmgate-text-secondary)]">days</span>
        </div>
        {@render fieldError(errors.localRetention, "context-local-retention-error")}
      </div>

      <div>
        {@render settingHeading("gatewaySessionRetentionDays", "context-gateway-retention")}
        <div class="mt-2 flex items-center gap-2">
          <input
            id="context-gateway-retention"
            class="input-field w-28"
            inputmode="numeric"
            placeholder="Keep"
            value={form.gatewayRetentionInput}
            oninput={(event) => update({ gatewayRetentionInput: event.currentTarget.value })}
            aria-invalid={errors.gatewayRetention !== null}
            aria-describedby={errors.gatewayRetention ? "context-gateway-retention-error" : undefined}
          />
          <span class="text-sm text-[var(--ellmgate-text-secondary)]">days</span>
        </div>
        {@render fieldError(errors.gatewayRetention, "context-gateway-retention-error")}
      </div>
    </section>

    <div class="flex justify-end">
      <button class="btn-primary" onclick={handleSave} disabled={!canSave}>
        {saving ? "Saving..." : "Save settings"}
      </button>
    </div>

    <WorkspaceMemoryCard />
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

<Sheet bind:open={showHelp} title="Context and sessions" width="2xl">
  {#snippet content()}
    <div class="px-6 py-5 space-y-6 text-sm text-[var(--ellmgate-text)]">
      <p>
        Every model can only read a certain amount of conversation at once, called its context window. These settings decide what
        happens when a conversation gets close to that limit, and how long conversations are kept afterwards.
      </p>
      <p>
        Each setting shows where it applies. <strong>All apps</strong> means the desktop app, terminal, VS Code, web app and console
        assistant.
      </p>
      <div class="rounded-lg border border-[var(--ellmgate-border)] overflow-hidden">
        <table class="w-full text-left text-sm">
          <thead class="bg-[var(--ellmgate-background)]">
            <tr>
              <th class="px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)] w-[200px]">Setting</th>
              <th class="px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)]">What it does</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-[var(--ellmgate-border)]">
            {#each Object.values(SETTING_COPY) as copy (copy.label)}
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">
                  {copy.label}
                  <div class="mt-1"><span class="badge badge-blue">{copy.appliesTo}</span></div>
                </td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">{copy.help}</td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
      <p class="text-[var(--ellmgate-text-secondary)]">
        When a conversation is too long for the model, people see a clear message asking them to compact it or start a new
        session, rather than an error from the provider. After a compaction every app shows "Earlier messages were summarised to
        make room."
      </p>
      <p class="text-[var(--ellmgate-text-secondary)]">
        The custom system prompt setting has been removed. Repository instruction files such as AGENTS.md always load.
      </p>
    </div>
  {/snippet}
  {#snippet footer()}
    <div class="px-6 py-4 flex justify-end"><button class="btn-primary" onclick={() => { showHelp = false }}>Got it</button></div>
  {/snippet}
</Sheet>
