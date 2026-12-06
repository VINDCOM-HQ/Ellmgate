<script lang="ts">
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { errorMessageOf } from "@vindcom/platform-core/http/error-body"
  import { addToast } from "#lib/stores/toast.svelte.ts"
  import { AppDefaultAgents } from "@vindcom/platform-core/schemas/app-default-agents"
  import { BUILT_IN_AGENT_TOGGLES, defaultAgentChoices } from "#lib/agent-defaults.ts"

  type PersonaSummary = { name: string; mode: string; enabled: boolean }

  let {
    personas,
    defaultPersonaName,
    consoleAssistantPersonaName,
    disabledNativeAgents = $bindable([]),
    defaultAgents = $bindable({}),
  }: {
    personas: PersonaSummary[]
    defaultPersonaName: string | null
    consoleAssistantPersonaName: string | null
    disabledNativeAgents?: string[]
    defaultAgents?: AppDefaultAgents.Settings
  } = $props()

  const choices = $derived(defaultAgentChoices(personas, disabledNativeAgents, consoleAssistantPersonaName))

  async function saveTenant(body: Record<string, unknown>): Promise<boolean> {
    try {
      const response = await consoleFetch("/api/v1/tenant", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      })
      if (response.ok) return true
      const err = await response.json().catch(() => ({ error: "Failed to update agents." }))
      addToast(errorMessageOf(err, "Failed to update agents."), "error")
      return false
    } catch {
      addToast("Failed to update agents.", "error")
      return false
    }
  }

  async function toggleNativeAgent(name: string) {
    const next = disabledNativeAgents.includes(name)
      ? disabledNativeAgents.filter((n) => n !== name)
      : [...disabledNativeAgents, name]
    if (await saveTenant({ disabledNativeAgents: next })) {
      disabledNativeAgents = next
      addToast(next.includes(name) ? `Disabled built-in agent "${name}".` : `Enabled built-in agent "${name}".`)
    }
  }

  async function setAppDefault(app: AppDefaultAgents.App, value: string) {
    const agent = value.length > 0 ? value : null
    if (await saveTenant({ defaultAgents: { [app]: agent } })) {
      defaultAgents = AppDefaultAgents.apply(defaultAgents, { [app]: agent })
      addToast(
        agent
          ? `${AppDefaultAgents.LABELS[app]} now starts with "${agent}".`
          : `${AppDefaultAgents.LABELS[app]} now uses the organisation default.`,
      )
    }
  }
</script>

<div class="card p-5 space-y-3">
  <div>
    <h2 class="text-sm font-semibold text-[var(--ellmgate-text)]">Built-in agents</h2>
    <p class="text-xs text-[var(--ellmgate-text-secondary)] mt-0.5">Agents shipped with every client. Disable one to remove it from the agent list, sub-agent tasks and mode switching fleet-wide; published personas are unaffected.</p>
  </div>
  <div class="space-y-2">
    {#each BUILT_IN_AGENT_TOGGLES as native (native.name)}
      <div class="flex items-center justify-between rounded-lg border border-[var(--ellmgate-border)] px-4 py-2.5">
        <div>
          <span class="text-sm font-medium text-[var(--ellmgate-text)]">{native.label}</span>
          <span class="ml-2 text-xs font-mono text-slate-400">{native.name}</span>
        </div>
        <div class="flex items-center gap-2 text-xs text-[var(--ellmgate-text-secondary)]">
          {disabledNativeAgents.includes(native.name) ? "Disabled" : "Enabled"}
          <button
            type="button"
            aria-label={`Toggle ${native.name}`}
            class="toggle {disabledNativeAgents.includes(native.name) ? 'bg-slate-200 dark:bg-slate-700' : 'toggle-on'}"
            onclick={() => toggleNativeAgent(native.name)}
          >
            <span class="toggle-dot {disabledNativeAgents.includes(native.name) ? 'translate-x-1' : 'translate-x-6'}"></span>
          </button>
        </div>
      </div>
    {/each}
  </div>
</div>

<div class="card p-5 space-y-3">
  <div>
    <h2 class="text-sm font-semibold text-[var(--ellmgate-text)]">Default agent per app</h2>
    <p class="text-xs text-[var(--ellmgate-text-secondary)] mt-0.5">The agent each app starts a session with when the user has not picked one. Apps left on the organisation default use the persona marked Default below{defaultPersonaName ? ` (${defaultPersonaName})` : ""}. With none marked, they use the first enabled primary persona by name that is not a built-in agent, and only then a built-in agent.</p>
  </div>
  <div class="space-y-2">
    {#each AppDefaultAgents.APPS as app (app)}
      <div class="flex items-center justify-between gap-4 rounded-lg border border-[var(--ellmgate-border)] px-4 py-2.5">
        <label for={`default-agent-${app}`} class="text-sm font-medium text-[var(--ellmgate-text)]">{AppDefaultAgents.LABELS[app]}</label>
        <select
          id={`default-agent-${app}`}
          class="select-field text-sm max-w-[240px]"
          value={defaultAgents[app] ?? ""}
          onchange={(e) => setAppDefault(app, e.currentTarget.value)}
        >
          <option value="">Organisation default</option>
          {#each choices as choice (choice)}
            <option value={choice}>{choice}</option>
          {/each}
          {#if defaultAgents[app] && !choices.includes(defaultAgents[app] ?? "")}
            <option value={defaultAgents[app]}>{defaultAgents[app]} (unavailable)</option>
          {/if}
        </select>
      </div>
    {/each}
  </div>
</div>
