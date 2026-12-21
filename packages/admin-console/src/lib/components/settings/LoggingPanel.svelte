<script lang="ts">
  import SettingsNotice from "#lib/components/settings/SettingsNotice.svelte"
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { onMount } from "svelte"
  import { page } from "$app/state"
  import PanelSkeleton from "#lib/components/PanelSkeleton.svelte"
  import { addToast } from "#lib/stores/toast.svelte.ts"
  import { TenantSettings } from "#lib/tenant-settings.ts"
  import { LoggingSettings } from "@vindcom/platform-core/schemas/logging-settings"
  import {
    COMPONENT_LABELS,
    DEBUG_END_LABELS,
    DEBUG_WINDOW_KEYS,
    INHERIT,
    KEEP_DEBUG_END,
    LEVEL_LABELS,
    LOGGING_SETTINGS_PATH,
    UNSET,
    componentChoice,
    debugEndChoice,
    debugEndStatus,
    effectiveLevel,
    formFromView,
    levelChoice,
    loggingStatusMessage,
    updateFromForm,
    usesDebug,
    withComponent,
    withDebugEnd,
    withLevel,
    type LoggingForm,
  } from "#lib/logging-form.ts"

  const LOAD_FAILED = "Could not load the log levels."
  const SAVE_FAILED = "Could not save the log levels."

  let form = $state<LoggingForm | null>(null)
  let loading = $state(true)
  let saving = $state(false)
  let errorMessage = $state("")

  const canSave = $derived(TenantSettings.canSave(page.data.permissionFlags))
  const debugSelected = $derived(form ? usesDebug(form) : false)
  const savedDebugStatus = $derived(form ? debugEndStatus(form.savedDebugUntil) : null)
  const canKeepSavedEnd = $derived(
    form?.savedDebugUntil ? !LoggingSettings.debugExpired(form.savedDebugUntil, Date.now()) : false,
  )

  function adopt(view: LoggingSettings.View) {
    form = formFromView(view)
  }

  onMount(async () => {
    try {
      const response = await consoleFetch(LOGGING_SETTINGS_PATH)
      if (!response.ok) throw new Error(loggingStatusMessage(response.status, LOAD_FAILED))
      adopt((await response.json()).data)
    } catch (error) {
      errorMessage = error instanceof Error ? error.message : LOAD_FAILED
    } finally {
      loading = false
    }
  })

  async function save() {
    if (!form || !canSave) return
    saving = true
    errorMessage = ""
    try {
      const response = await consoleFetch(LOGGING_SETTINGS_PATH, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(updateFromForm(form)),
      })
      const body = await response.json()
      if (!response.ok) throw new Error(loggingStatusMessage(response.status, SAVE_FAILED))
      adopt(body.data)
      addToast("Log levels saved. Clients apply them at their next configuration sync.")
    } catch (error) {
      errorMessage = error instanceof Error ? error.message : SAVE_FAILED
    } finally {
      saving = false
    }
  }
</script>

{#if loading}
  <PanelSkeleton />
{:else if form}
  <div class="card p-6 space-y-6">
    <div>
      <div class="text-xs font-semibold uppercase tracking-widest text-[var(--ellmgate-text-secondary)]">Logging</div>
      <p class="mt-1 text-sm text-[var(--ellmgate-text-secondary)]">
        How much each component writes to its own logs. Leave the default unset to keep built-in levels.
      </p>
    </div>

    {#if errorMessage}
      <SettingsNotice tone="error" role="alert">{errorMessage}</SettingsNotice>
    {/if}

    <label class="block text-sm">
      <span class="font-medium text-[var(--ellmgate-text)]">Default level</span>
      <select
        class="select-field mt-1.5"
        disabled={!canSave}
        value={form.level}
        aria-describedby="logging-default-hint"
        onchange={(event) => {
          if (form) form = withLevel(form, levelChoice(event.currentTarget.value))
        }}
      >
        <option value={UNSET}>Not set (built-in levels)</option>
        {#each LoggingSettings.LEVELS as level (level)}
          <option value={level}>{LEVEL_LABELS[level]}</option>
        {/each}
      </select>
      <span id="logging-default-hint" class="mt-1.5 block text-xs text-[var(--ellmgate-text-secondary)]">
        Error records only failures. Warning adds degraded and refused operations. Information adds lifecycle events.
        Debug adds per-request detail.
      </span>
    </label>

    <fieldset class="space-y-3" disabled={!canSave || form.level === UNSET}>
      <legend class="text-sm font-medium text-[var(--ellmgate-text)]">Per component</legend>
      <p class="text-xs text-[var(--ellmgate-text-secondary)]">
        Override the default level for one component. Components on the default follow it.
      </p>
      <div class="rounded-lg border border-[var(--ellmgate-border)] overflow-hidden">
        <table class="w-full text-left text-sm">
          <thead class="bg-[var(--ellmgate-background)]">
            <tr>
              <th class="px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)]">Component</th>
              <th class="px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)]">Level</th>
              <th class="px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)]">In effect</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-[var(--ellmgate-border)]">
            {#each LoggingSettings.COMPONENTS as component (component)}
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)]">
                  <label for={`logging-${component}`}>{COMPONENT_LABELS[component]}</label>
                </td>
                <td class="px-4 py-2">
                  <select
                    id={`logging-${component}`}
                    class="select-field"
                    value={form.components[component]}
                    onchange={(event) => {
                      if (form) form = withComponent(form, component, componentChoice(event.currentTarget.value))
                    }}
                  >
                    <option value={INHERIT}>Default</option>
                    {#each LoggingSettings.LEVELS as level (level)}
                      <option value={level}>{LEVEL_LABELS[level]}</option>
                    {/each}
                  </select>
                </td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">{effectiveLevel(form, component)}</td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    </fieldset>

    {#if debugSelected}
      <SettingsNotice tone="warning" role="status">
        Debug writes much more and can fill disks faster. Turn it back down once you have what you need.
      </SettingsNotice>

      <label class="block text-sm">
        <span class="font-medium text-[var(--ellmgate-text)]">Debug until</span>
        <select
          class="select-field mt-1.5"
          disabled={!canSave}
          value={form.debugEnd}
          aria-describedby="logging-debug-end-hint"
          onchange={(event) => {
            if (form) form = withDebugEnd(form, debugEndChoice(event.currentTarget.value, form))
          }}
        >
          {#if canKeepSavedEnd}
            <option value={KEEP_DEBUG_END}>Keep the saved end</option>
          {/if}
          {#each DEBUG_WINDOW_KEYS as window (window)}
            <option value={window}>{DEBUG_END_LABELS[window]}</option>
          {/each}
        </select>
        <span id="logging-debug-end-hint" class="mt-1.5 block text-xs text-[var(--ellmgate-text-secondary)]">
          When the end passes, every component on Debug reverts to Information on its own, even without a new
          configuration sync. Debug always has an end, at most seven days ahead.
        </span>
      </label>
    {/if}

    {#if savedDebugStatus}
      <p class="text-xs text-[var(--ellmgate-text-secondary)]" role="status">{savedDebugStatus}</p>
    {/if}

    <p class="text-xs text-[var(--ellmgate-text-secondary)]">
      Engines, apps and the WebUI apply a change at their next configuration sync; the gateway at its next trust sync.
      Upgrade the gateway and devices before setting a level: older versions refuse configuration that carries one.
    </p>

    <div class="flex justify-end">
      {#if canSave}
        <button type="button" class="btn-primary" disabled={saving} onclick={save}>
          {saving ? "Saving..." : "Save log levels"}
        </button>
      {:else}
        <p class="text-xs text-[var(--ellmgate-text-secondary)]">Read only. Saving needs the Manage the platform permission.</p>
      {/if}
    </div>
  </div>
{:else}
  <SettingsNotice tone="error" role="alert">{errorMessage || LOAD_FAILED}</SettingsNotice>
{/if}
