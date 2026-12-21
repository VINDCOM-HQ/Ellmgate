<script lang="ts">
  import TokenListInput from "./TokenListInput.svelte"
  import type { HarnessForm } from "./harness-form"

  let { form = $bindable(), knownTools }: { form: HarnessForm; knownTools: readonly string[] } = $props()

  const toolSuggestions = $derived([...knownTools, "mcp:*", "ext:*"])

  function updateGuidance(index: number, field: "tool" | "text", value: string) {
    form = { ...form, toolGuidance: form.toolGuidance.map((entry, i) => (i === index ? { ...entry, [field]: value } : entry)) }
  }
</script>

<fieldset class="harness-group">
  <legend>Guidance</legend>
  <p class="harness-help">Written guidance for the model. It never changes what policy allows.</p>
  <label for="harness-working-rules" class="block text-sm font-medium">Working rules</label>
  <textarea
    id="harness-working-rules"
    class="input-field min-h-[140px] font-mono text-sm"
    maxlength="4000"
    aria-describedby="harness-working-rules-help"
    value={form.workingRules}
    oninput={(event) => { form = { ...form, workingRules: event.currentTarget.value } }}
  ></textarea>
  <p id="harness-working-rules-help" class="harness-help">Short rules, one per line. {form.workingRules.length} of 4,000 characters.</p>
</fieldset>

<fieldset class="harness-group">
  <legend>Tool set</legend>
  <p class="harness-help">Narrow the tools this persona is offered. Tools outside the set are not offered at all; policy still decides every call to the ones inside it.</p>
  <div class="flex flex-col gap-2 sm:flex-row sm:gap-6">
    <label class="flex items-center gap-2 text-sm">
      <input type="radio" name="harness-tool-set" checked={!form.toolSetLimited} onchange={() => { form = { ...form, toolSetLimited: false } }} />
      Every tool policy allows
    </label>
    <label class="flex items-center gap-2 text-sm">
      <input type="radio" name="harness-tool-set" checked={form.toolSetLimited} onchange={() => { form = { ...form, toolSetLimited: true } }} />
      Only these tools
    </label>
  </div>
  {#if form.toolSetLimited}
    <TokenListInput
      id="harness-tool-set"
      label="Tool set"
      values={form.toolSet}
      suggestions={toolSuggestions}
      placeholder="read, bash, mcp:github:*"
      describedby="harness-tool-set-help"
      onchange={(toolSet) => { form = { ...form, toolSet } }}
    />
    <p id="harness-tool-set-help" class="harness-help">Exact tool names, or a pattern ending in <code>:*</code> such as <code>mcp:*</code> for every MCP tool.{form.toolSet.length === 0 ? " An empty set offers no tools." : ""}</p>
  {/if}
</fieldset>

<fieldset class="harness-group">
  <legend>Tool guidance</legend>
  <p class="harness-help">How this persona should use a tool. Shown to the model only for tools it is offered.</p>
  {#each form.toolGuidance as entry, index (index)}
    <div class="grid gap-2 rounded-lg border border-[var(--border)] p-3 sm:grid-cols-[12rem_minmax(0,1fr)_auto]">
      <input
        type="text"
        class="input-field font-mono text-sm"
        aria-label={`Tool for guidance ${index + 1}`}
        list="harness-guidance-tools"
        spellcheck="false"
        value={entry.tool}
        oninput={(event) => updateGuidance(index, "tool", event.currentTarget.value)}
      />
      <textarea
        class="input-field min-h-[64px] text-sm"
        aria-label={`Guidance ${index + 1}`}
        maxlength="1000"
        value={entry.text}
        oninput={(event) => updateGuidance(index, "text", event.currentTarget.value)}
      ></textarea>
      <button type="button" class="btn-ghost-destructive self-start" aria-label={`Remove guidance ${index + 1}`} onclick={() => { form = { ...form, toolGuidance: form.toolGuidance.filter((_, i) => i !== index) } }}>Remove</button>
    </div>
  {/each}
  <datalist id="harness-guidance-tools">
    {#each knownTools as tool (tool)}<option value={tool}></option>{/each}
  </datalist>
  <button type="button" class="btn-ghost self-start" disabled={form.toolGuidance.length >= 64} onclick={() => { form = { ...form, toolGuidance: [...form.toolGuidance, { tool: "", text: "" }] } }}>+ Add guidance</button>
</fieldset>
