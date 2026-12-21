<script lang="ts">
  import { Info, ShieldCheck } from "@lucide/svelte"
  import Toggle from "#lib/components/Toggle.svelte"
  import type { BuiltInHarnessView } from "#lib/built-in-harness-view.ts"
  import HarnessToolFields from "./HarnessToolFields.svelte"
  import HarnessDelegationFields from "./HarnessDelegationFields.svelte"
  import HarnessCheckFields from "./HarnessCheckFields.svelte"
  import HarnessLimitFields from "./HarnessLimitFields.svelte"
  import { harnessForm, type HarnessForm, type HarnessIssue } from "./harness-form"

  let {
    form = $bindable(),
    builtIns,
    knownTools,
    skills,
    agentNames,
    issues = [],
    lockedReason = null,
  }: {
    form: HarnessForm
    builtIns: readonly BuiltInHarnessView.Summary[]
    knownTools: readonly string[]
    skills: readonly string[]
    agentNames: readonly string[]
    issues?: readonly HarnessIssue[]
    lockedReason?: string | null
  } = $props()

  let template = $state("")

  function startFrom(name: string) {
    const source = builtIns.find((entry) => entry.name === name)
    if (!source) return
    form = { ...harnessForm({ ...source.harness, checkScripts: [], triggers: [] }), enabled: true }
    template = ""
  }

  const uniqueIssues = $derived([...new Set(issues.map((issue) => issue.message))])
</script>

<div class="harness-editor space-y-5">
  <p class="harness-policy-line">
    <ShieldCheck class="h-4 w-4 shrink-0" aria-hidden="true" />
    <span>A harness only narrows. Policy still decides every tool call, sub-agent, script and trigger.</span>
  </p>

  {#if lockedReason}
    <div class="alert alert-info" role="status">
      <Info class="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <p class="text-sm">{lockedReason}</p>
    </div>
  {:else}
    <div class="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-[var(--border)] p-4">
      <div class="min-w-0">
        <p id="harness-enabled-label" class="text-sm font-medium">Give this persona its own harness</p>
        <p class="harness-help">Off, the persona runs with the engine's defaults and the policy that applies to the person.</p>
      </div>
      <Toggle id="harness-enabled" label="Give this persona its own harness" checked={form.enabled} onchange={(enabled) => { form = { ...form, enabled } }} />
    </div>

    {#if form.enabled}
      <div class="flex flex-wrap items-end gap-2">
        <div class="min-w-0">
          <label for="harness-template" class="block text-sm font-medium">Start from a built-in harness</label>
          <select id="harness-template" class="select-field max-w-xs" bind:value={template} aria-describedby="harness-template-help">
            <option value="">Choose a built-in</option>
            {#each builtIns as entry (entry.name)}<option value={entry.name}>{entry.name}</option>{/each}
          </select>
        </div>
        <button type="button" class="btn-secondary" disabled={template === ""} onclick={() => startFrom(template)}>Copy into this harness</button>
        <p id="harness-template-help" class="harness-help w-full">Copies its rules, tools, guidance, delegation, skills and limits over what is here now. Check scripts and triggers are not copied.</p>
      </div>

      {#if uniqueIssues.length > 0}
        <div class="alert alert-error" role="alert">
          <ul class="list-disc space-y-1 pl-5 text-sm">
            {#each uniqueIssues as message (message)}<li>{message}</li>{/each}
          </ul>
        </div>
      {/if}

      <HarnessToolFields bind:form {knownTools} />
      <HarnessDelegationFields bind:form {agentNames} {skills} />
      <HarnessCheckFields bind:form {agentNames} />
      <HarnessLimitFields bind:form />
    {/if}
  {/if}
</div>

<style>
  .harness-policy-line {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    border-left: 2px solid var(--primary);
    padding: 0.25rem 0 0.25rem 0.75rem;
    font-size: 0.875rem;
    color: var(--foreground);
  }

  .harness-editor :global(.harness-group) {
    display: flex;
    min-width: 0;
    flex-direction: column;
    gap: 0.75rem;
    border: 1px solid var(--border);
    border-radius: 0.875rem;
    background: var(--card);
    padding: 1.25rem;
  }

  .harness-editor :global(.harness-group > legend) {
    float: left;
    width: 100%;
    padding: 0;
    font-family: var(--font-display);
    font-size: 0.9375rem;
    font-weight: 600;
  }

  .harness-editor :global(.harness-help) {
    font-size: 0.75rem;
    line-height: 1.125rem;
    color: var(--muted-foreground);
  }
</style>
