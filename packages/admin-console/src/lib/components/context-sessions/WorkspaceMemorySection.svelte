<script lang="ts">
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { errorMessageOf } from "@vindcom/platform-core/http/error-body"
  import Toggle from "#lib/components/Toggle.svelte"
  import SettingRow from "#lib/components/settings/SettingRow.svelte"
  import SettingsSaveBar from "#lib/components/settings/SettingsSaveBar.svelte"
  import { onMount } from "svelte"
  import { addToast } from "#lib/stores/toast.svelte.ts"
  import { SAVE_GROUP_NOTE, workspaceMemoryChanged } from "./context-sessions-sections.ts"
  import {
    INITIAL_WORKSPACE_MEMORY_FORM,
    WORKSPACE_MEMORY_COPY,
    buildWorkspaceMemoryRequest,
    isWorkspaceMemoryFormValid,
    parseWorkspaceMemoryView,
    workspaceMemoryErrors,
    type WorkspaceMemoryForm,
  } from "./workspace-memory-form.ts"

  let { dirty = $bindable(false) }: { dirty?: boolean } = $props()

  let form: WorkspaceMemoryForm = $state(INITIAL_WORKSPACE_MEMORY_FORM)
  let saved: WorkspaceMemoryForm = $state(INITIAL_WORKSPACE_MEMORY_FORM)
  let loaded = $state(false)
  let saving = $state(false)
  let invalid = $state(false)

  const errors = $derived(workspaceMemoryErrors(form))
  const canSave = $derived(loaded && !saving && isWorkspaceMemoryFormValid(form))

  $effect(() => {
    dirty = loaded && workspaceMemoryChanged(saved, form)
  })

  function applyView(data: unknown): boolean {
    const view = parseWorkspaceMemoryView(data)
    if (!view) return false
    form = view.form
    saved = view.form
    invalid = view.invalid
    return true
  }

  function update(patch: Partial<WorkspaceMemoryForm>) {
    form = { ...form, ...patch }
  }

  onMount(async () => {
    try {
      const response = await consoleFetch("/api/v1/memory-policy")
      if (response.ok) {
        const body = await response.json()
        if (applyView(body?.data)) {
          loaded = true
        } else {
          addToast("Workspace memory settings could not be read.", "error")
        }
      } else {
        addToast("Failed to load workspace memory settings.", "error")
      }
    } catch {
      addToast("Failed to load workspace memory settings.", "error")
    }
  })

  async function save() {
    if (!canSave) return
    saving = true
    try {
      const response = await consoleFetch("/api/v1/memory-policy", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(buildWorkspaceMemoryRequest(form)),
      })
      if (response.ok) {
        const body = await response.json().catch(() => null)
        if (!applyView(body?.data)) {
          invalid = false
          saved = form
        }
        addToast("Workspace memory settings saved.")
      } else {
        const body = await response.json().catch(() => null)
        addToast(errorMessageOf(body, "Failed to save workspace memory settings."), "error")
      }
    } catch {
      addToast("Failed to save workspace memory settings.", "error")
    } finally {
      saving = false
    }
  }
</script>

{#if invalid}
  <p class="alert-error rounded-lg px-4 py-3 text-sm" role="alert" data-testid="workspace-memory-invalid">
    The saved policy is not valid, so workspace memory is off for everyone. Review every setting below and save to replace it.
  </p>
{/if}

<div class="card" data-testid="workspace-memory-card">
  <SettingRow
    id="workspace-memory-enabled"
    layout="inline"
    copy={WORKSPACE_MEMORY_COPY.enabled}
  >
    {#snippet control(describedBy)}
      <Toggle
        id="workspace-memory-enabled"
        describedby={describedBy}
        checked={form.enabled}
        label={WORKSPACE_MEMORY_COPY.enabled.label}
        onchange={(checked) => update({ enabled: checked })}
      />
    {/snippet}
  </SettingRow>

  <SettingRow id="workspace-memory-retention" copy={WORKSPACE_MEMORY_COPY.retentionDays} error={errors.retention}>
    {#snippet control(describedBy)}
      <div class="flex items-center gap-2">
        <input
          id="workspace-memory-retention"
          class="input-field w-28"
          inputmode="numeric"
          placeholder="Keep"
          value={form.retentionInput}
          oninput={(event) => update({ retentionInput: event.currentTarget.value })}
          aria-invalid={errors.retention !== null}
          aria-describedby={describedBy}
        />
        <span class="text-sm text-[var(--ellmgate-text-secondary)]">days</span>
      </div>
    {/snippet}
  </SettingRow>

  <SettingRow id="workspace-memory-cap" copy={WORKSPACE_MEMORY_COPY.maxFactsPerWorkspace} error={errors.cap}>
    {#snippet control(describedBy)}
      <input
        id="workspace-memory-cap"
        class="input-field w-28"
        inputmode="numeric"
        placeholder="No limit"
        value={form.capInput}
        oninput={(event) => update({ capInput: event.currentTarget.value })}
        aria-invalid={errors.cap !== null}
        aria-describedby={describedBy}
      />
    {/snippet}
  </SettingRow>

  <SettingRow id="workspace-memory-halls" copy={WORKSPACE_MEMORY_COPY.disallowedHalls} error={errors.halls}>
    {#snippet control(describedBy)}
      <textarea
        id="workspace-memory-halls"
        class="input-field w-full max-w-md"
        rows="3"
        placeholder="personal"
        value={form.hallsInput}
        oninput={(event) => update({ hallsInput: event.currentTarget.value })}
        aria-invalid={errors.halls !== null}
        aria-describedby={describedBy}
      ></textarea>
    {/snippet}
  </SettingRow>

  <SettingRow id="workspace-memory-digest" copy={WORKSPACE_MEMORY_COPY.digestTokens} error={errors.digest}>
    {#snippet control(describedBy)}
      <div class="flex items-center gap-2">
        <input
          id="workspace-memory-digest"
          class="input-field w-28"
          inputmode="numeric"
          placeholder="200"
          value={form.digestInput}
          oninput={(event) => update({ digestInput: event.currentTarget.value })}
          aria-invalid={errors.digest !== null}
          aria-describedby={describedBy}
        />
        <span class="text-sm text-[var(--ellmgate-text-secondary)]">tokens</span>
      </div>
    {/snippet}
  </SettingRow>

  <SettingsSaveBar
    note={SAVE_GROUP_NOTE["workspace-memory"]}
    label="Save workspace memory"
    {dirty}
    {saving}
    disabled={!canSave}
    testId="workspace-memory-save"
    onsave={save}
  />
</div>
