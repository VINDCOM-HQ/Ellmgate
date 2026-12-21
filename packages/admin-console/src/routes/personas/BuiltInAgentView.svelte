<script lang="ts">
  import { untrack } from "svelte"
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { errorMessageOf } from "@vindcom/platform-core/http/error-body"
  import { addToast } from "#lib/stores/toast.svelte.ts"
  import SettingsSaveBar from "#lib/components/settings/SettingsSaveBar.svelte"
  import { BuiltInAgents } from "#lib/built-in-agents.ts"
  import { BuiltInHarnessView } from "#lib/built-in-harness-view.ts"
  import { availabilityForm, availabilitySummary, availabilityValue, type AudienceTargets } from "#lib/personas/availability-form.ts"
  import type { AgentHarness } from "@vindcom/platform-core/schemas/agent-harness"
  import { Info } from "@lucide/svelte"
  import AvailabilityEditor from "./AvailabilityEditor.svelte"
  import PersonaUsageCard from "./PersonaUsageCard.svelte"
  import { PersonaActivityView } from "#lib/personas/persona-activity-view.ts"

  let {
    summary,
    availability,
    switchedOff,
    canManage,
    audience,
    keptCopyId = null,
    usage = null,
  }: {
    summary: BuiltInHarnessView.Summary
    availability: AgentHarness.Availability | null
    switchedOff: boolean
    canManage: boolean
    audience: AudienceTargets
    keptCopyId?: string | null
    usage?: PersonaActivityView.Usage | null
  } = $props()

  const spend = $derived(usage ? PersonaActivityView.spend(usage.total) : null)

  const entry = $derived(BuiltInAgents.find(summary.name))
  const facts = $derived(BuiltInHarnessView.facts(summary.harness))
  const guidance = $derived(Object.entries(summary.harness.toolGuidance ?? {}))
  let stored = $state<AgentHarness.Availability | null>(untrack(() => availability))
  let form = $state(untrack(() => availabilityForm(availability)))
  let baseline = $state(untrack(() => JSON.stringify(availabilityValue(availabilityForm(availability)))))
  let saving = $state(false)
  let problem = $state<string | null>(null)
  const dirty = $derived(JSON.stringify(availabilityValue(form)) !== baseline)

  $effect.pre(() => {
    const next = availability
    if (untrack(() => dirty)) return
    stored = next
    form = availabilityForm(next)
    baseline = JSON.stringify(availabilityValue(availabilityForm(next)))
  })

  async function save() {
    saving = true
    problem = null
    try {
      const response = await consoleFetch(`/api/v1/personas/availability/${encodeURIComponent(summary.name)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ availability: availabilityValue(form) }),
      })
      const body = await response.json().catch(() => ({}))
      if (!response.ok) {
        problem = errorMessageOf(body, "Availability could not be saved.")
        return
      }
      const saved = (body as { data?: { availability?: AgentHarness.Availability | null } }).data?.availability ?? null
      stored = saved
      form = availabilityForm(saved)
      baseline = JSON.stringify(availabilityValue(form))
      addToast(`Saved where ${summary.name} is available.`)
    } catch {
      problem = "Availability could not be saved."
    } finally {
      saving = false
    }
  }
</script>

<div class="mx-auto w-full max-w-6xl space-y-6 pb-6">
  <header class="space-y-3">
    <nav aria-label="Breadcrumb" class="flex flex-wrap items-center gap-2 text-sm text-[var(--muted-foreground)]">
      <a href="/personas" class="underline underline-offset-4">Back</a><span aria-hidden="true">/</span><span aria-current="page">Built-in agent</span>
    </nav>
    <div class="flex flex-wrap items-center gap-3">
      <h1 class="text-2xl font-semibold">{entry?.label ?? summary.name}</h1>
      <code class="text-sm text-[var(--muted-foreground)]">{summary.name}</code>
      <span class="badge badge-blue">Built-in</span>
      {#if switchedOff}
        <span class="badge badge-gray gap-1.5"><span class="status-dot" aria-hidden="true"></span>Switched off</span>
      {:else}
        <span class="badge badge-green gap-1.5"><span class="status-dot" data-tone="green" aria-hidden="true"></span>On</span>
      {/if}
    </div>
    <p class="max-w-3xl text-sm text-[var(--muted-foreground)]">{summary.description}</p>
    <p class="max-w-3xl text-sm">Ships with the engine and cannot be edited. Switch it off on the Personas page, choose below where it is available, and restrict it through policy. To change how it works, create a custom persona and start its harness from this one.</p>
  </header>

  {#if keptCopyId}
    <div class="alert alert-info" role="status">
      <Info class="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <p>A kept copy of the former console persona still uses the name <code>{summary.name}</code>. The engine runs this built-in and does not use the copy's prompt. <a class="link-primary" href={`/personas/${encodeURIComponent(keptCopyId)}`}>Open the kept copy</a> to delete it or keep it under a new name.</p>
    </div>
  {/if}

  <section class="card space-y-5 p-6" aria-labelledby="built-in-harness-title">
    <div>
      <h2 id="built-in-harness-title" class="text-lg font-semibold">Harness</h2>
      <p class="text-xs text-[var(--muted-foreground)]">Version {summary.harness.version}, read only.</p>
    </div>
    <dl class="built-in-facts">
      {#each facts as fact (fact.label)}
        <div><dt>{fact.label}</dt><dd>{fact.value}</dd></div>
      {/each}
    </dl>
    {#if summary.harness.workingRules}
      <div class="space-y-2">
        <h3 class="text-sm font-semibold">Working rules</h3>
        <pre class="built-in-pre">{summary.harness.workingRules}</pre>
      </div>
    {/if}
    {#if summary.harness.toolSet}
      <div class="space-y-2">
        <h3 class="text-sm font-semibold">Tool set</h3>
        <ul class="flex flex-wrap gap-1.5" aria-label="Tool set">
          {#each summary.harness.toolSet as tool (tool)}<li class="built-in-tool">{tool}</li>{/each}
        </ul>
      </div>
    {/if}
    {#if guidance.length > 0}
      <details class="rounded-lg border border-[var(--border)]">
        <summary class="cursor-pointer px-4 py-3 text-sm font-medium">Tool guidance for {guidance.length} {guidance.length === 1 ? "tool" : "tools"}</summary>
        <dl class="space-y-3 border-t border-[var(--border)] px-4 py-3">
          {#each guidance as [tool, text] (tool)}
            <div><dt class="font-mono text-xs font-medium">{tool}</dt><dd class="text-sm text-[var(--muted-foreground)]">{text}</dd></div>
          {/each}
        </dl>
      </details>
    {/if}
  </section>

  <section class="card overflow-hidden" aria-labelledby="built-in-availability-title">
    <div class="space-y-4 p-6">
      <div>
        <h2 id="built-in-availability-title" class="text-lg font-semibold">Availability</h2>
        <p class="text-sm text-[var(--muted-foreground)]">Now: {availabilitySummary(stored)}.</p>
        {#if usage}
          <p class="text-sm text-[var(--muted-foreground)]" data-testid="built-in-usage-summary">
            Last 30 days: {#if spend}<span class="font-mono tabular-nums text-[var(--foreground)]">{spend.cost}</span>, {spend.requests}{:else}no recorded usage{/if}. <a class="link-primary" href="#persona-usage-title">Usage</a>
          </p>
        {/if}
      </div>
      {#if keptCopyId}
        <p class="text-xs text-[var(--muted-foreground)]">The kept copy sets where it is available, on its own page.</p>
      {:else if canManage}
        <AvailabilityEditor bind:form targets={audience} idPrefix="built-in-availability" />
      {:else}
        <p class="text-xs text-[var(--muted-foreground)]">Read only. Changing availability needs the Manage AI permission.</p>
      {/if}
    </div>
    {#if canManage && !keptCopyId}
      <SettingsSaveBar note={`Saves where ${summary.name} is offered and who receives it.`} {problem} label="Save availability" {dirty} {saving} disabled={!dirty} testId="save-built-in-availability" onsave={save} />
    {/if}
  </section>

  {#if usage}
    <PersonaUsageCard {usage} name={summary.name} />
  {/if}
</div>

<style>
  .built-in-facts {
    display: grid;
    gap: 0.75rem 1.5rem;
    grid-template-columns: repeat(auto-fit, minmax(12rem, 1fr));
  }

  .built-in-facts dt {
    font-size: 0.75rem;
    color: var(--muted-foreground);
  }

  .built-in-facts dd {
    font-size: 0.875rem;
    font-weight: 500;
  }

  .built-in-pre {
    white-space: pre-wrap;
    border-radius: 0.625rem;
    background: var(--muted);
    padding: 0.75rem 1rem;
    font-family: var(--font-mono);
    font-size: 0.8125rem;
    line-height: 1.25rem;
  }

  .built-in-tool {
    border: 1px solid var(--border);
    border-radius: 999px;
    padding: 0.125rem 0.625rem;
    font-family: var(--font-mono);
    font-size: 0.75rem;
  }
</style>
