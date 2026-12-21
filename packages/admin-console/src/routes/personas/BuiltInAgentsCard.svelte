<script lang="ts">
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { errorMessageOf } from "@vindcom/platform-core/http/error-body"
  import { addToast } from "#lib/stores/toast.svelte.ts"
  import Toggle from "#lib/components/Toggle.svelte"
  import { BuiltInAgents } from "#lib/built-in-agents.ts"
  import { availabilitySummary } from "#lib/personas/availability-form.ts"
  import type { AgentHarness } from "@vindcom/platform-core/schemas/agent-harness"

  type PersonaSummary = { id: string; name: string; enabled: boolean; formerBuiltIn?: boolean }

  let {
    personas,
    availability,
    canSwitch,
    disabledNativeAgents = $bindable([]),
  }: {
    personas: readonly PersonaSummary[]
    availability: Readonly<Record<string, AgentHarness.Availability>>
    canSwitch: boolean
    disabledNativeAgents?: string[]
  } = $props()

  const keptCopies = $derived(
    new Map(
      personas
        .filter((persona) => persona.enabled && !BuiltInAgents.hasRow(persona.name))
        .map((persona) => [persona.name, persona]),
    ),
  )

  const switchedOff = (name: string): boolean => disabledNativeAgents.includes(name)

  async function toggle(name: string, on: boolean) {
    const next = on ? disabledNativeAgents.filter((entry) => entry !== name) : [...disabledNativeAgents, name]
    try {
      const response = await consoleFetch("/api/v1/tenant", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ disabledNativeAgents: next }),
      })
      if (!response.ok) {
        const body = await response.json().catch(() => ({ error: "Failed to update agents." }))
        addToast(errorMessageOf(body, "Failed to update agents."), "error")
        return
      }
      disabledNativeAgents = next
      addToast(on ? `Switched on the built-in agent "${name}".` : `Switched off the built-in agent "${name}".`)
    } catch {
      addToast("Failed to update agents.", "error")
    }
  }
</script>

<section class="card overflow-hidden" aria-labelledby="built-in-agents-title" data-testid="built-in-agents-card">
  <div class="space-y-1 p-5 pb-3">
    <h2 id="built-in-agents-title" class="text-sm font-semibold text-[var(--ellmgate-text)]">Built-in agents</h2>
    <p class="max-w-3xl text-xs text-[var(--ellmgate-text-secondary)]">
      Agents that ship with the engine. They cannot be edited: switch one off, choose where it is available, or restrict it through
      policy. To change how one works, create a custom persona and start its harness from the built-in.
    </p>
  </div>
  <ul class="built-in-grid">
    {#each BuiltInAgents.ALL as agent (agent.name)}
      {@const kept = keptCopies.get(agent.name)}
      {@const off = switchedOff(agent.name)}
      <li class="built-in-row">
        <div class="min-w-0 flex-1">
          <div class="flex flex-wrap items-center gap-2">
            <a href={`/personas/built-in/${agent.name}`} class="text-sm font-medium text-[var(--ellmgate-text)] underline-offset-4 hover:underline">{agent.label}</a>
            <code class="text-xs text-[var(--ellmgate-text-secondary)]">{agent.name}</code>
          </div>
          <p class="text-xs text-[var(--ellmgate-text-secondary)]">{agent.role}. {availabilitySummary(availability[agent.name])}.</p>
        </div>
        <div class="flex shrink-0 items-center gap-3 whitespace-nowrap text-xs text-[var(--ellmgate-text-secondary)]">
          {#if kept}
            <a href={`/personas/${encodeURIComponent(kept.id)}`} class="link-primary">Kept copy</a>
          {/if}
          {#if canSwitch}
            <span aria-hidden="true">{off ? "Off" : "On"}</span>
            <Toggle label={`Switch ${agent.name} on or off`} checked={!off} onchange={(on) => toggle(agent.name, on)} />
          {:else}
            <span>{off ? "Off" : "On"}</span>
          {/if}
        </div>
      </li>
    {/each}
  </ul>
  {#if !canSwitch}
    <p class="border-t border-[var(--border)] px-5 py-3 text-xs text-[var(--ellmgate-text-secondary)]">Read only. Switching built-in agents needs the Manage the platform permission.</p>
  {/if}
</section>

<style>
  .built-in-grid {
    display: grid;
    gap: 1px;
    border-top: 1px solid var(--border);
    background: var(--border);
  }

  @media (min-width: 1280px) {
    .built-in-grid {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }

    .built-in-row:last-child:nth-child(odd) {
      grid-column: 1 / -1;
    }
  }

  .built-in-row {
    background: var(--card);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem 1rem;
    padding: 0.75rem 1.25rem;
  }
</style>
