<script lang="ts">
  import Toggle from "#lib/components/Toggle.svelte"
  import TokenListInput from "./TokenListInput.svelte"
  import type { HarnessForm } from "./harness-form"

  let {
    form = $bindable(),
    agentNames,
    skills,
  }: { form: HarnessForm; agentNames: readonly string[]; skills: readonly string[] } = $props()
</script>

<fieldset class="harness-group">
  <legend>Delegation</legend>
  <p class="harness-help">Which sub-agents this persona may start, and how. Each sub-agent runs under its own harness and the person's policy; the strictest limit wins.</p>
  <div class="flex items-center justify-between gap-4">
    <span id="harness-delegation-label" class="text-sm font-medium">Set delegation for this persona</span>
    <Toggle label="Set delegation for this persona" checked={form.delegationSet} onchange={(delegationSet) => { form = { ...form, delegationSet } }} />
  </div>
  {#if form.delegationSet}
    <div class="flex flex-col gap-2 sm:flex-row sm:gap-6">
      <label class="flex items-center gap-2 text-sm">
        <input type="radio" name="harness-targets" checked={!form.delegationTargetsLimited} onchange={() => { form = { ...form, delegationTargetsLimited: false } }} />
        Any agent policy allows
      </label>
      <label class="flex items-center gap-2 text-sm">
        <input type="radio" name="harness-targets" checked={form.delegationTargetsLimited} onchange={() => { form = { ...form, delegationTargetsLimited: true } }} />
        Only these agents
      </label>
    </div>
    {#if form.delegationTargetsLimited}
      <TokenListInput
        id="harness-delegation-targets"
        label="Delegation targets"
        values={form.delegationTargets}
        suggestions={agentNames}
        placeholder="explore"
        onchange={(delegationTargets) => { form = { ...form, delegationTargets } }}
      />
    {/if}
    <div class="grid gap-4 sm:grid-cols-2">
      <div>
        <label for="harness-delegation-mode" class="block text-sm font-medium">Sub-agents may</label>
        <select id="harness-delegation-mode" class="select-field" value={form.delegationMode} onchange={(event) => { form = { ...form, delegationMode: event.currentTarget.value === "read_only" ? "read_only" : "write" } }}>
          <option value="write">Write where policy allows</option>
          <option value="read_only">Only read</option>
        </select>
      </div>
      <label class="flex items-center gap-2 self-end text-sm">
        <input type="checkbox" checked={form.requireScope} onchange={() => { form = { ...form, requireScope: !form.requireScope } }} />
        A writing sub-agent must declare the files it may change
      </label>
      <div>
        <label for="harness-max-depth" class="block text-sm font-medium">Levels below this persona</label>
        <input id="harness-max-depth" type="number" min="0" max="2" step="1" inputmode="numeric" class="input-field" placeholder="Up to the engine ceiling" aria-describedby="harness-max-depth-help" value={form.maxDepth} oninput={(event) => { form = { ...form, maxDepth: event.currentTarget.value } }} />
        <p id="harness-max-depth-help" class="harness-help">Counted from this persona, not from the top. The engine never goes deeper than 2 levels below the person's own session, and your sub-agent policy can lower that.</p>
      </div>
      <div>
        <label for="harness-max-parallel" class="block text-sm font-medium">Its sub-agents at once</label>
        <input id="harness-max-parallel" type="number" min="1" max="16" step="1" inputmode="numeric" class="input-field" placeholder="Up to the session limit" aria-describedby="harness-max-parallel-help" value={form.maxParallel} oninput={(event) => { form = { ...form, maxParallel: event.currentTarget.value } }} />
        <p id="harness-max-parallel-help" class="harness-help">How many of this persona's own sub-agents run together. How many run across the whole session comes from your sub-agent policy and what the machine can take.</p>
      </div>
    </div>
  {/if}
</fieldset>

<fieldset class="harness-group">
  <legend>Skills</legend>
  <p class="harness-help">Managed skills this persona uses. Only skills you have delivered from the Skills page reach the engine.</p>
  <TokenListInput
    id="harness-skills"
    label="Skills"
    values={form.skills}
    suggestions={skills}
    placeholder="code-review"
    onchange={(next) => { form = { ...form, skills: next } }}
  />
</fieldset>
