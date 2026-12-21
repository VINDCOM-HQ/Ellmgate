<script lang="ts">
  import { AgentHarness } from "@vindcom/platform-core/schemas/agent-harness"
  import {
    INTERPRETERS,
    TRIGGER_ACTIONS,
    TRIGGER_EVENTS,
    emptyCheckScript,
    emptyTrigger,
    type CheckScriptForm,
    type HarnessForm,
    type TriggerForm,
  } from "./harness-form"

  let { form = $bindable(), agentNames }: { form: HarnessForm; agentNames: readonly string[] } = $props()

  const MAX_ENTRIES = 16
  const scriptNames = $derived(form.checkScripts.map((script) => script.name.trim()).filter((name) => name !== ""))

  function updateScript(index: number, change: Partial<CheckScriptForm>) {
    form = { ...form, checkScripts: form.checkScripts.map((script, i) => (i === index ? { ...script, ...change } : script)) }
  }

  function updateTrigger(index: number, change: Partial<TriggerForm>) {
    form = { ...form, triggers: form.triggers.map((trigger, i) => (i === index ? { ...trigger, ...change } : trigger)) }
  }

  const isInterpreter = (value: string): value is CheckScriptForm["interpreter"] => (INTERPRETERS as readonly string[]).includes(value)
  const isEvent = (value: string): value is TriggerForm["event"] => TRIGGER_EVENTS.some((event) => event.value === value)
  const isKind = (value: string): value is TriggerForm["kind"] => TRIGGER_ACTIONS.some((action) => action.value === value)
</script>

<fieldset class="harness-group">
  <legend>Check scripts</legend>
  <p class="harness-help">Helper scripts the agent can run to check its work. They run through the governed shell under policy, and the engine refuses one whose content no longer matches its fingerprint, which the console computes when you save.</p>
  {#each form.checkScripts as script, index (index)}
    <div class="space-y-2 rounded-lg border border-[var(--border)] p-3">
      <div class="grid gap-2 sm:grid-cols-[minmax(0,1fr)_10rem_auto]">
        <div>
          <label for={`harness-script-${index}-name`} class="block text-xs font-medium">Name</label>
          <input id={`harness-script-${index}-name`} type="text" class="input-field font-mono text-sm" spellcheck="false" maxlength="64" placeholder="lint" value={script.name} oninput={(event) => updateScript(index, { name: event.currentTarget.value })} />
        </div>
        <div>
          <label for={`harness-script-${index}-interpreter`} class="block text-xs font-medium">Interpreter</label>
          <select id={`harness-script-${index}-interpreter`} class="select-field font-mono text-sm" value={script.interpreter} onchange={(event) => { const value = event.currentTarget.value; if (isInterpreter(value)) updateScript(index, { interpreter: value }) }}>
            {#each INTERPRETERS as interpreter (interpreter)}<option value={interpreter}>{interpreter}</option>{/each}
          </select>
        </div>
        <button type="button" class="btn-ghost-destructive self-end" aria-label={`Remove check script ${index + 1}`} onclick={() => { form = { ...form, checkScripts: form.checkScripts.filter((_, i) => i !== index) } }}>Remove</button>
      </div>
      <label for={`harness-script-${index}-content`} class="block text-xs font-medium">Content</label>
      <textarea id={`harness-script-${index}-content`} class="input-field min-h-[120px] font-mono text-sm" spellcheck="false" value={script.content} oninput={(event) => updateScript(index, { content: event.currentTarget.value })}></textarea>
      <p class="harness-help">Fingerprint (SHA-256) <code class="break-all">{AgentHarness.contentDigest(script.content)}</code></p>
    </div>
  {/each}
  <button type="button" class="btn-ghost self-start" disabled={form.checkScripts.length >= MAX_ENTRIES} onclick={() => { form = { ...form, checkScripts: [...form.checkScripts, emptyCheckScript()] } }}>+ Add check script</button>
</fieldset>

<fieldset class="harness-group">
  <legend>Triggers</legend>
  <p class="harness-help">When something happens, take an ordinary step. A trigger never approves, skips or changes a policy decision.</p>
  {#each form.triggers as trigger, index (index)}
    <div class="space-y-2 rounded-lg border border-[var(--border)] p-3">
      <div class="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]">
        <div>
          <label for={`harness-trigger-${index}-event`} class="block text-xs font-medium">When</label>
          <select id={`harness-trigger-${index}-event`} class="select-field text-sm" value={trigger.event} onchange={(event) => { const value = event.currentTarget.value; if (isEvent(value)) updateTrigger(index, { event: value }) }}>
            {#each TRIGGER_EVENTS as option (option.value)}<option value={option.value}>{option.label}</option>{/each}
          </select>
        </div>
        <div>
          <label for={`harness-trigger-${index}-kind`} class="block text-xs font-medium">Then</label>
          <select id={`harness-trigger-${index}-kind`} class="select-field text-sm" value={trigger.kind} onchange={(event) => { const value = event.currentTarget.value; if (isKind(value)) updateTrigger(index, { kind: value }) }}>
            {#each TRIGGER_ACTIONS as option (option.value)}<option value={option.value}>{option.label}</option>{/each}
          </select>
        </div>
        <button type="button" class="btn-ghost-destructive self-end" aria-label={`Remove trigger ${index + 1}`} onclick={() => { form = { ...form, triggers: form.triggers.filter((_, i) => i !== index) } }}>Remove</button>
      </div>
      {#if trigger.kind === "run_script"}
        <label for={`harness-trigger-${index}-script`} class="block text-xs font-medium">Check script</label>
        <select id={`harness-trigger-${index}-script`} class="select-field font-mono text-sm" value={trigger.script} onchange={(event) => updateTrigger(index, { script: event.currentTarget.value })}>
          <option value="">Choose a check script</option>
          {#each scriptNames as name (name)}<option value={name}>{name}</option>{/each}
          {#if trigger.script && !scriptNames.includes(trigger.script)}<option value={trigger.script}>{trigger.script} (not in this harness)</option>{/if}
        </select>
      {:else if trigger.kind === "delegate_check"}
        <div class="grid gap-2 sm:grid-cols-[14rem_minmax(0,1fr)]">
          <div>
            <label for={`harness-trigger-${index}-persona`} class="block text-xs font-medium">Sub-agent</label>
            <input id={`harness-trigger-${index}-persona`} type="text" class="input-field font-mono text-sm" list="harness-trigger-agents" spellcheck="false" value={trigger.persona} oninput={(event) => updateTrigger(index, { persona: event.currentTarget.value })} />
          </div>
          <div>
            <label for={`harness-trigger-${index}-prompt`} class="block text-xs font-medium">What to check</label>
            <textarea id={`harness-trigger-${index}-prompt`} class="input-field min-h-[64px] text-sm" maxlength="2000" value={trigger.prompt} oninput={(event) => updateTrigger(index, { prompt: event.currentTarget.value })}></textarea>
          </div>
        </div>
      {:else}
        <label for={`harness-trigger-${index}-text`} class="block text-xs font-medium">Reminder</label>
        <input id={`harness-trigger-${index}-text`} type="text" class="input-field text-sm" maxlength="500" placeholder="The tests failed: fix them before finishing." value={trigger.text} oninput={(event) => updateTrigger(index, { text: event.currentTarget.value })} />
      {/if}
    </div>
  {/each}
  <datalist id="harness-trigger-agents">
    {#each agentNames as name (name)}<option value={name}></option>{/each}
  </datalist>
  <button type="button" class="btn-ghost self-start" disabled={form.triggers.length >= MAX_ENTRIES} onclick={() => { form = { ...form, triggers: [...form.triggers, emptyTrigger()] } }}>+ Add trigger</button>
</fieldset>
