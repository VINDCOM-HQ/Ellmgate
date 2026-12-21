<script lang="ts">
  import { untrack } from "svelte"
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { errorMessageOf } from "@vindcom/platform-core/http/error-body"
  import { addToast } from "#lib/stores/toast.svelte.ts"
  import Toggle from "#lib/components/Toggle.svelte"
  import SettingsSaveBar from "#lib/components/settings/SettingsSaveBar.svelte"
  import type { ImprovementTargeting } from "@vindcom/platform-core/schemas/improvement-targeting"
  import { audienceSummary, type AudienceTargets } from "#lib/personas/availability-form.ts"
  import { improvementForm, improvementProblem, improvementValue } from "#lib/personas/improvement-form.ts"
  import AudiencePickers from "./AudiencePickers.svelte"

  let {
    stored,
    agentNames,
    targets,
    canManage,
  }: {
    stored: ImprovementTargeting.Stored | null
    agentNames: readonly string[]
    targets: AudienceTargets
    canManage: boolean
  } = $props()

  let form = $state(untrack(() => improvementForm(stored)))
  let baseline = $state(untrack(() => JSON.stringify(improvementValue(improvementForm(stored)))))
  let saving = $state(false)
  let problem = $state<string | null>(null)
  const dirty = $derived(JSON.stringify(improvementValue(form)) !== baseline)
  const formProblem = $derived(improvementProblem(form))

  $effect.pre(() => {
    const next = stored
    if (untrack(() => dirty)) return
    form = improvementForm(next)
    baseline = JSON.stringify(improvementValue(improvementForm(next)))
  })

  const missingAgents = $derived(form.agents.filter((name) => !agentNames.includes(name)))

  function toggleAgent(name: string) {
    const agents = form.agents.includes(name) ? form.agents.filter((entry) => entry !== name) : [...form.agents, name]
    form = { ...form, agents }
  }

  async function save() {
    saving = true
    problem = null
    try {
      const response = await consoleFetch("/api/v1/personas/improvement-policy", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ improvementPolicy: improvementValue(form) }),
      })
      const body = await response.json().catch(() => ({}))
      if (!response.ok) {
        problem = errorMessageOf(body, "The improvement settings could not be saved.")
        return
      }
      const saved = (body as { data?: ImprovementTargeting.Stored | null }).data ?? null
      form = improvementForm(saved)
      baseline = JSON.stringify(improvementValue(form))
      addToast(saved ? "Saved the improvement settings." : "Turned the improvement loop off.")
    } catch {
      problem = "The improvement settings could not be saved."
    } finally {
      saving = false
    }
  }
</script>

<section class="card overflow-hidden" aria-labelledby="improvement-title" data-testid="improvement-card">
  <div class="space-y-5 p-5">
    <div class="space-y-1">
      <h2 id="improvement-title" class="text-sm font-semibold text-[var(--ellmgate-text)]">Improvement loop</h2>
      <p class="max-w-3xl text-xs text-[var(--ellmgate-text-secondary)]">
        On a large task an agent can try a few approaches in scratch copies of the workspace, keep the best result and apply it through
        the normal edit tools. Every try runs under the person's own policy: blocked actions stay blocked and asks still reach the
        person. Each persona's harness sets how many approaches it tries and a spend ceiling per task, and gateway budgets still apply.
      </p>
    </div>

    <div class="flex flex-wrap items-center justify-between gap-4 border-t border-[var(--border)] pt-4">
      <div class="min-w-0">
        <p class="text-sm font-medium">Let agents improve how they work on a task</p>
        <p class="text-xs text-[var(--muted-foreground)]">Off, no agent runs the loop and no lessons are kept, whatever a harness says.</p>
      </div>
      <Toggle id="improvement-enabled" label="Let agents improve how they work on a task" checked={form.enabled} disabled={!canManage} onchange={(enabled) => { form = { ...form, enabled } }} />
    </div>

    {#if form.enabled}
      <fieldset class="improvement-group" disabled={!canManage}>
        <legend class="text-sm font-medium">Agents</legend>
        <div class="flex flex-col gap-2 sm:flex-row sm:gap-6">
          <label class="flex items-center gap-2 text-sm"><input type="radio" name="improvement-agents" checked={form.allAgents} onchange={() => { form = { ...form, allAgents: true } }} />All agents</label>
          <label class="flex items-center gap-2 text-sm"><input type="radio" name="improvement-agents" checked={!form.allAgents} onchange={() => { form = { ...form, allAgents: false } }} />Only these agents</label>
        </div>
        {#if !form.allAgents}
          <div class="flex flex-wrap gap-2" role="group" aria-label="Agents that may run the loop">
            {#each agentNames as name (name)}
              <label class="chip-toggle font-mono {form.agents.includes(name) ? 'chip-toggle-active' : ''}">
                <input type="checkbox" class="sr-only" checked={form.agents.includes(name)} onchange={() => toggleAgent(name)} />
                {name}
              </label>
            {/each}
            {#each missingAgents as name (name)}
              <label class="chip-toggle chip-toggle-active font-mono">
                <input type="checkbox" class="sr-only" checked onchange={() => toggleAgent(name)} />
                {name} (no longer exists)
              </label>
            {/each}
          </div>
        {/if}
      </fieldset>

      <div class="flex flex-wrap items-center justify-between gap-4 border-t border-[var(--border)] pt-4">
        <div class="min-w-0">
          <p class="text-sm font-medium">Keep lessons</p>
          <p class="max-w-3xl text-xs text-[var(--muted-foreground)]">A lesson stays with the person who ran the task and the same persona, is checked for secrets and instructions before it is kept, and can be viewed and cleared by that person.</p>
        </div>
        <Toggle id="improvement-lessons" label="Keep lessons" checked={form.lessons} disabled={!canManage} onchange={(lessons) => { form = { ...form, lessons } }} />
      </div>

      <fieldset class="improvement-group" disabled={!canManage}>
        <legend class="text-sm font-medium">Who it runs for</legend>
        {#if canManage}
          <AudiencePickers
            audience={{ userIds: form.userIds, roleIds: form.roleIds, departmentIds: form.departmentIds }}
            {targets}
            everyoneLine="Everyone who receives the chosen agents. Pick people, roles or departments to narrow it."
            onchange={(next) => { form = { ...form, ...next } }}
          />
        {:else}
          <p class="text-sm">{audienceSummary(form)}</p>
        {/if}
      </fieldset>
    {/if}

    {#if !canManage}
      <p class="text-xs text-[var(--muted-foreground)]">Read only. Changing the improvement loop needs the Manage AI permission.</p>
    {/if}
  </div>
  {#if canManage}
    <SettingsSaveBar
      note="Saves the organisation's improvement loop and lessons settings."
      problem={problem ?? formProblem}
      label="Save improvement settings"
      {dirty}
      {saving}
      disabled={!dirty || formProblem !== null}
      testId="save-improvement"
      onsave={save}
    />
  {/if}
</section>

<style>
  .improvement-group {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
    border-top: 1px solid var(--border);
    padding-top: 1rem;
  }

  .improvement-group > legend {
    float: left;
    width: 100%;
    padding: 0;
  }

  label.chip-toggle {
    cursor: pointer;
  }

  label.chip-toggle:has(input:focus-visible) {
    outline: 2px solid var(--ring);
    outline-offset: 2px;
  }
</style>
