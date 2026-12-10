<script lang="ts">
  import { onMount } from "svelte"
  import { page } from "$app/state"
  import { ArrowLeft } from "@lucide/svelte"
  import { PolicyBlock } from "@vindcom/platform-core/schemas/policy-block"
  import { errorMessageOf } from "@vindcom/platform-core/http/error-body"
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { addToast } from "#lib/stores/toast.svelte.ts"
  import PanelSkeleton from "#lib/components/PanelSkeleton.svelte"
  import Toggle from "#lib/components/Toggle.svelte"
  import {
    POLICY_BLOCK_SETTINGS_PATH,
    BLOCK_SETTINGS_SCOPE,
    READ_ONLY_NOTICE,
    canEditBlockSettings,
    changedSettings,
    draftProblem,
    settingsFromApi,
  } from "#lib/policy-controls/block-settings-view.ts"
  import { BLOCK_MODE_LABELS } from "#lib/policy-controls/controls-view.ts"

  const MODE_DESCRIPTIONS: Readonly<Record<PolicyBlock.Mode, string>> = {
    end_turn:
      "The rest of the agent's planned actions are not run and the turn finishes, so the person can review what was blocked. Nothing already running is cancelled.",
    continue:
      "The agent is told what kind of action was blocked and carries on. The turn ends once it reaches the per-turn limit.",
  }

  let saved: PolicyBlock.Settings = $state(PolicyBlock.DEFAULTS)
  let draft: PolicyBlock.Settings = $state(PolicyBlock.DEFAULTS)
  let loading = $state(true)
  let saving = $state(false)

  const editable = $derived(canEditBlockSettings(page.data.permissionFlags))
  const changes = $derived(changedSettings(saved, draft))
  const problem = $derived(draftProblem(draft))
  const dirty = $derived(Object.keys(changes).length > 0)

  onMount(async () => {
    try {
      const response = await consoleFetch(POLICY_BLOCK_SETTINGS_PATH)
      if (response.ok) {
        saved = settingsFromApi(await response.json())
        draft = saved
      } else {
        addToast("Failed to load policy settings.", "error")
      }
    } catch {
      addToast("Failed to load policy settings.", "error")
    } finally {
      loading = false
    }
  })

  function limitFrom(value: string): number {
    return Number(value)
  }

  async function save() {
    if (!editable || !dirty || problem) return
    saving = true
    try {
      const response = await consoleFetch(POLICY_BLOCK_SETTINGS_PATH, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(changes),
      })
      const body = await response.json().catch(() => null)
      if (!response.ok) {
        addToast(errorMessageOf(body, "Failed to save policy settings."), "error")
        return
      }
      saved = settingsFromApi(body)
      draft = saved
      addToast("Policy settings saved.")
    } catch {
      addToast("Network error.", "error")
    } finally {
      saving = false
    }
  }
</script>

<svelte:head>
  <title>Policy settings - {page.data.branding?.appName ?? "Admin Console"}</title>
</svelte:head>

<div class="space-y-6">
  <div>
    <a href="/policies" class="inline-flex items-center gap-1.5 text-sm text-[var(--ellmgate-text-secondary)] hover:text-[var(--ellmgate-text)]">
      <ArrowLeft class="h-4 w-4" strokeWidth={1.75} /> Policies
    </a>
    <h1 class="mt-2 text-2xl font-semibold text-[var(--ellmgate-text)]">Policy settings</h1>
    <p class="mt-1 max-w-3xl text-sm text-[var(--ellmgate-text-secondary)]">
      What happens when an organisation policy blocks an agent's action. {BLOCK_SETTINGS_SCOPE} The agent is told the kind of action that was blocked, never the rule.
    </p>
    {#if !editable}
      <p class="mt-2 text-xs text-[var(--ellmgate-text-secondary)]">{READ_ONLY_NOTICE}</p>
    {/if}
  </div>

  {#if loading}
    <PanelSkeleton />
  {:else}
    <div class="card space-y-6 p-6">
      <fieldset class="space-y-3" disabled={!editable}>
        <legend class="text-sm font-semibold text-[var(--ellmgate-text)]">When a policy blocks an action</legend>
        <div class="grid gap-3 md:grid-cols-2">
          {#each PolicyBlock.MODES as mode (mode)}
            <label
              class="flex cursor-pointer items-start gap-3 rounded-lg border p-4 transition-colors
                {draft.default === mode
                ? 'border-[var(--ellmgate-primary)] bg-[color-mix(in_srgb,var(--ellmgate-primary)_8%,transparent)]'
                : 'border-[var(--ellmgate-border)] hover:bg-[color-mix(in_srgb,var(--ellmgate-primary)_6%,transparent)]'}"
            >
              <input
                type="radio"
                name="policy-block-default"
                class="mt-1"
                value={mode}
                checked={draft.default === mode}
                onchange={() => { draft = { ...draft, default: mode } }}
              />
              <span class="min-w-0">
                <span class="block text-sm font-medium text-[var(--ellmgate-text)]">{BLOCK_MODE_LABELS[mode]}</span>
                <span class="block text-xs text-[var(--ellmgate-text-secondary)]">{MODE_DESCRIPTIONS[mode]}</span>
              </span>
            </label>
          {/each}
        </div>
      </fieldset>

      <div class="flex items-start justify-between gap-4 border-t border-[var(--ellmgate-border)] pt-6">
        <div class="min-w-0">
          <span id="allow-policy-override-label" class="block text-sm font-semibold text-[var(--ellmgate-text)]">Let individual policies choose</span>
          <p class="mt-0.5 max-w-2xl text-xs text-[var(--ellmgate-text-secondary)]">
            When on, each tool access policy can use this default, end the turn or let the agent continue. When several policies block the same action, ending the turn wins.
          </p>
        </div>
        <Toggle
          checked={draft.allowPolicyOverride}
          disabled={!editable}
          label="Let individual policies choose"
          onchange={(allowPolicyOverride) => { draft = { ...draft, allowPolicyOverride } }}
        />
      </div>

      <div class="grid gap-4 border-t border-[var(--ellmgate-border)] pt-6 md:grid-cols-2">
        <label class="block">
          <span class="block text-sm font-semibold text-[var(--ellmgate-text)]">Blocks per turn</span>
          <span class="mb-2 block text-xs text-[var(--ellmgate-text-secondary)]">
            With "Let it continue", the turn ends at this many organisation blocks ({PolicyBlock.TURN_LIMIT.min} to {PolicyBlock.TURN_LIMIT.max}).
          </span>
          <input
            type="number"
            class="input-field max-w-[8rem] tabular-nums"
            min={PolicyBlock.TURN_LIMIT.min}
            max={PolicyBlock.TURN_LIMIT.max}
            step="1"
            value={draft.perTurnLimit}
            disabled={!editable}
            oninput={(event) => { draft = { ...draft, perTurnLimit: limitFrom(event.currentTarget.value) } }}
          />
        </label>
        <label class="block">
          <span class="block text-sm font-semibold text-[var(--ellmgate-text)]">Blocks per session</span>
          <span class="mb-2 block text-xs text-[var(--ellmgate-text-secondary)]">
            In either mode, at this many blocks the session is put on hold until the person acknowledges it ({PolicyBlock.SESSION_LIMIT.min} to {PolicyBlock.SESSION_LIMIT.max}).
          </span>
          <input
            type="number"
            class="input-field max-w-[8rem] tabular-nums"
            min={PolicyBlock.SESSION_LIMIT.min}
            max={PolicyBlock.SESSION_LIMIT.max}
            step="1"
            value={draft.perSessionLimit}
            disabled={!editable}
            oninput={(event) => { draft = { ...draft, perSessionLimit: limitFrom(event.currentTarget.value) } }}
          />
        </label>
      </div>

      {#if problem}
        <p class="text-xs font-medium text-[var(--ellmgate-error)]" role="alert">{problem}</p>
      {/if}

      {#if editable}
        <div class="flex items-center gap-3 border-t border-[var(--ellmgate-border)] pt-6">
          <button class="btn-primary" onclick={save} disabled={saving || !dirty || problem !== null}>
            {saving ? "Saving..." : "Save settings"}
          </button>
          <button class="btn-ghost" onclick={() => { draft = saved }} disabled={!dirty || saving}>Discard changes</button>
        </div>
      {/if}
    </div>
  {/if}
</div>
