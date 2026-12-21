<script lang="ts">
  import Toggle from "#lib/components/Toggle.svelte"
  import type { HarnessForm } from "./harness-form"

  let { form = $bindable() }: { form: HarnessForm } = $props()

  const isMode = (value: string): value is HarnessForm["improvementMode"] => ["off", "offer", "automatic"].includes(value)
</script>

<fieldset class="harness-group">
  <legend>Loop limits</legend>
  <p class="harness-help">Lower the engine's own ceilings for this persona. Leave a field empty to keep the ceiling. A limit can only lower, never raise.</p>
  <div class="grid gap-4 sm:grid-cols-3">
    <div>
      <label for="harness-max-steps" class="block text-sm font-medium">Steps per turn</label>
      <input id="harness-max-steps" type="number" min="1" max="200" step="1" inputmode="numeric" class="input-field" placeholder="200" value={form.maxSteps} oninput={(event) => { form = { ...form, maxSteps: event.currentTarget.value } }} />
    </div>
    <div>
      <label for="harness-wall-time" class="block text-sm font-medium">Wall time (minutes)</label>
      <input id="harness-wall-time" type="number" min="1" max="1440" step="1" inputmode="numeric" class="input-field" placeholder="No limit" value={form.wallTimeMinutes} oninput={(event) => { form = { ...form, wallTimeMinutes: event.currentTarget.value } }} />
    </div>
    <div>
      <label for="harness-max-retries" class="block text-sm font-medium">Retries</label>
      <input id="harness-max-retries" type="number" min="0" max="10" step="1" inputmode="numeric" class="input-field" placeholder="Engine default" value={form.maxRetries} oninput={(event) => { form = { ...form, maxRetries: event.currentTarget.value } }} />
    </div>
  </div>
</fieldset>

<fieldset class="harness-group">
  <legend>Improvement and lessons</legend>
  <p class="harness-help">How this persona may try better approaches to a large task, where the organisation's improvement setting on the Personas page lets the loop run. Each try is an ordinary session under the person's policy, in a scratch copy of the workspace.</p>
  <div class="grid gap-4 sm:grid-cols-3">
    <div>
      <label for="harness-improvement-mode" class="block text-sm font-medium">Improvement</label>
      <select id="harness-improvement-mode" class="select-field" value={form.improvementMode} onchange={(event) => { const value = event.currentTarget.value; if (isMode(value)) form = { ...form, improvementMode: value } }}>
        <option value="off">Off</option>
        <option value="offer">Offer it to the person</option>
        <option value="automatic">Run it automatically</option>
      </select>
    </div>
    <div>
      <label for="harness-candidates" class="block text-sm font-medium">Approaches to try</label>
      <input id="harness-candidates" type="number" min="1" max="4" step="1" inputmode="numeric" class="input-field" value={form.candidates} oninput={(event) => { form = { ...form, candidates: event.currentTarget.value } }} />
    </div>
    <div>
      <label for="harness-spend-ceiling" class="block text-sm font-medium">Spend ceiling (USD)</label>
      <input id="harness-spend-ceiling" type="number" min="0.01" max="1000" step="0.01" inputmode="decimal" class="input-field" placeholder="No ceiling" aria-describedby="harness-spend-help" value={form.spendCeilingUsd} oninput={(event) => { form = { ...form, spendCeilingUsd: event.currentTarget.value } }} />
    </div>
  </div>
  <p id="harness-spend-help" class="harness-help">The loop stops when one task's tries reach this amount. Gateway budgets still apply on top.</p>
  <div class="flex flex-wrap items-center justify-between gap-4 border-t border-[var(--border)] pt-3">
    <div class="min-w-0">
      <p class="text-sm font-medium">Keep lessons</p>
      <p class="harness-help">A short lesson from a finished loop, kept only for the same person and this persona, screened and shown to the model as information.</p>
    </div>
    <Toggle label="Keep lessons" checked={form.lessonsEnabled} onchange={(lessonsEnabled) => { form = { ...form, lessonsEnabled } }} />
  </div>
  {#if form.lessonsEnabled}
    <div class="max-w-xs">
      <label for="harness-max-kept" class="block text-sm font-medium">Lessons kept per person</label>
      <input id="harness-max-kept" type="number" min="0" max="50" step="1" inputmode="numeric" class="input-field" value={form.maxKept} oninput={(event) => { form = { ...form, maxKept: event.currentTarget.value } }} />
    </div>
  {/if}
</fieldset>
