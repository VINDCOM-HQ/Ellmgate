<script lang="ts">
  import type { ContentFilterFormRule } from "#lib/content-filter-form.ts"

  let {
    rules,
    onchange,
  }: {
    rules: readonly ContentFilterFormRule[]
    onchange: (nextRules: ContentFilterFormRule[]) => void
  } = $props()

  function addRule() {
    onchange([...rules, { pattern: "", reason: "" }])
  }

  function removeRule(index: number) {
    onchange(rules.filter((_, i) => i !== index))
  }

  function updateRule(index: number, field: keyof ContentFilterFormRule, value: string) {
    onchange(rules.map((rule, i) => (i === index ? { ...rule, [field]: value } : rule)))
  }
</script>

<div>
  <div class="flex items-center justify-between mb-2">
    <span class="text-sm font-medium text-[var(--ellmgate-text)]">Blocking Patterns</span>
    <button class="btn-ghost" onclick={addRule}>+ Add Pattern</button>
  </div>

  {#if rules.length === 0}
    <div class="rounded-lg border border-dashed border-[var(--ellmgate-border)] p-6 text-center">
      <p class="text-sm text-[var(--ellmgate-text-secondary)]">No patterns defined yet.</p>
      <p class="text-xs text-[var(--ellmgate-text-secondary)] mt-1">Click "Add Pattern" to block prompts that match a regular expression.</p>
    </div>
  {:else}
    <div class="grid grid-cols-[1fr_1fr_40px] gap-2 mb-1 px-1">
      <span class="text-xs font-medium text-[var(--ellmgate-text-secondary)]">Pattern</span>
      <span class="text-xs font-medium text-[var(--ellmgate-text-secondary)]">Reason shown to the user</span>
      <span></span>
    </div>
    <div class="space-y-2">
      {#each rules as rule, i}
        <div class="grid grid-cols-[1fr_1fr_40px] gap-2 items-center">
          <input
            type="text"
            value={rule.pattern}
            placeholder="e.g. \bproject\s+falcon\b"
            aria-label="Pattern {i + 1}"
            class="input-field text-sm font-mono"
            oninput={(e) => updateRule(i, "pattern", e.currentTarget.value)}
          />
          <input
            type="text"
            value={rule.reason}
            placeholder="e.g. Confidential project name"
            aria-label="Reason {i + 1}"
            class="input-field text-sm"
            oninput={(e) => updateRule(i, "reason", e.currentTarget.value)}
          />
          <button class="btn-ghost-destructive px-2 justify-self-center" aria-label="Remove pattern {i + 1}" onclick={() => removeRule(i)}>
            &times;
          </button>
        </div>
      {/each}
    </div>
  {/if}

  <div class="mt-3 rounded-lg bg-[color-mix(in_srgb,var(--ellmgate-surface)_80%,var(--ellmgate-background))] border border-[var(--ellmgate-border)] p-4">
    <p class="text-xs text-[var(--ellmgate-text-secondary)]">
      <strong>How content filters work:</strong> the gateway checks every chat prompt against each pattern and blocks the turn on the first match, showing its reason (or "prompt blocked" when the reason is blank).
      Patterns are case-insensitive regular expressions. Lookahead, lookbehind and backreferences are not supported and are rejected when you save.
    </p>
  </div>
</div>
