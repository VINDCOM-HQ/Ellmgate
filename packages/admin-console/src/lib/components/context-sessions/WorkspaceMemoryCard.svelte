<script lang="ts">
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { errorMessageOf } from "@vindcom/platform-core/http/error-body"
  import Toggle from "#lib/components/Toggle.svelte"
  import { onMount } from "svelte"
  import { addToast } from "#lib/stores/toast.svelte.ts"
  import {
    INITIAL_WORKSPACE_MEMORY_FORM,
    WORKSPACE_MEMORY_COPY,
    buildWorkspaceMemoryRequest,
    isWorkspaceMemoryFormValid,
    parseWorkspaceMemoryView,
    workspaceMemoryErrors,
    type WorkspaceMemoryForm,
    type WorkspaceMemoryKey,
  } from "./workspace-memory-form"

  let form: WorkspaceMemoryForm = $state(INITIAL_WORKSPACE_MEMORY_FORM)
  let loaded = $state(false)
  let saving = $state(false)
  let invalid = $state(false)

  const errors = $derived(workspaceMemoryErrors(form))
  const canSave = $derived(loaded && !saving && isWorkspaceMemoryFormValid(form))

  function applyView(data: unknown): boolean {
    const view = parseWorkspaceMemoryView(data)
    if (!view) return false
    form = view.form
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
        if (!applyView(body?.data)) invalid = false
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

{#snippet heading(key: WorkspaceMemoryKey, forId?: string)}
  <div class="flex flex-wrap items-center gap-2">
    {#if forId}
      <label for={forId} class="text-sm font-medium text-[var(--ellmgate-text)]">{WORKSPACE_MEMORY_COPY[key].label}</label>
    {:else}
      <span class="text-sm font-medium text-[var(--ellmgate-text)]">{WORKSPACE_MEMORY_COPY[key].label}</span>
    {/if}
    <span class="badge badge-blue whitespace-nowrap" data-testid="memory-applies-to-{key}">{WORKSPACE_MEMORY_COPY[key].appliesTo}</span>
  </div>
  <p class="text-xs text-[var(--ellmgate-text-secondary)] mt-1 max-w-3xl">{WORKSPACE_MEMORY_COPY[key].help}</p>
{/snippet}

{#snippet fieldError(message: string | null, id: string)}
  {#if message}
    <p id={id} class="text-xs text-[var(--ellmgate-error)] mt-1">{message}</p>
  {/if}
{/snippet}

<section class="card p-6 space-y-6" aria-labelledby="workspace-memory-heading" data-testid="workspace-memory-card">
  <div>
    <h2 id="workspace-memory-heading" class="text-lg font-medium text-[var(--ellmgate-text)]">Workspace memory</h2>
    <p class="text-sm text-[var(--ellmgate-text-secondary)] mt-0.5">Has its own save button.</p>
  </div>

  {#if invalid}
    <p class="text-sm text-[var(--ellmgate-error)]" role="alert" data-testid="workspace-memory-invalid">
      The saved policy is not valid, so workspace memory is off for everyone. Review every setting below and save to replace it.
    </p>
  {/if}

  <div class="flex items-start justify-between gap-6">
    <div>{@render heading("enabled")}</div>
    <Toggle
      checked={form.enabled}
      label={WORKSPACE_MEMORY_COPY.enabled.label}
      onchange={(checked) => update({ enabled: checked })}
    />
  </div>

  <div>
    {@render heading("retentionDays", "workspace-memory-retention")}
    <div class="mt-2 flex items-center gap-2">
      <input
        id="workspace-memory-retention"
        class="input-field w-28"
        inputmode="numeric"
        placeholder="Keep"
        value={form.retentionInput}
        oninput={(event) => update({ retentionInput: event.currentTarget.value })}
        aria-invalid={errors.retention !== null}
        aria-describedby={errors.retention ? "workspace-memory-retention-error" : undefined}
      />
      <span class="text-sm text-[var(--ellmgate-text-secondary)]">days</span>
    </div>
    {@render fieldError(errors.retention, "workspace-memory-retention-error")}
  </div>

  <div>
    {@render heading("maxFactsPerWorkspace", "workspace-memory-cap")}
    <input
      id="workspace-memory-cap"
      class="input-field mt-2 w-28"
      inputmode="numeric"
      placeholder="No limit"
      value={form.capInput}
      oninput={(event) => update({ capInput: event.currentTarget.value })}
      aria-invalid={errors.cap !== null}
      aria-describedby={errors.cap ? "workspace-memory-cap-error" : undefined}
    />
    {@render fieldError(errors.cap, "workspace-memory-cap-error")}
  </div>

  <div>
    {@render heading("disallowedHalls", "workspace-memory-halls")}
    <textarea
      id="workspace-memory-halls"
      class="input-field mt-2 w-full max-w-md"
      rows="3"
      placeholder="personal"
      value={form.hallsInput}
      oninput={(event) => update({ hallsInput: event.currentTarget.value })}
      aria-invalid={errors.halls !== null}
      aria-describedby={errors.halls ? "workspace-memory-halls-error" : undefined}
    ></textarea>
    {@render fieldError(errors.halls, "workspace-memory-halls-error")}
  </div>

  <div>
    {@render heading("digestTokens", "workspace-memory-digest")}
    <div class="mt-2 flex items-center gap-2">
      <input
        id="workspace-memory-digest"
        class="input-field w-28"
        inputmode="numeric"
        placeholder="200"
        value={form.digestInput}
        oninput={(event) => update({ digestInput: event.currentTarget.value })}
        aria-invalid={errors.digest !== null}
        aria-describedby={errors.digest ? "workspace-memory-digest-error" : undefined}
      />
      <span class="text-sm text-[var(--ellmgate-text-secondary)]">tokens</span>
    </div>
    {@render fieldError(errors.digest, "workspace-memory-digest-error")}
  </div>

  <div class="flex justify-end">
    <button class="btn-secondary" onclick={save} disabled={!canSave} data-testid="workspace-memory-save">
      {saving ? "Saving..." : "Save workspace memory"}
    </button>
  </div>
</section>
