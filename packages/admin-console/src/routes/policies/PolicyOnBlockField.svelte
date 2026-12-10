<script lang="ts">
  import type { PolicyBlock } from "@vindcom/platform-core/schemas/policy-block"
  import { BLOCK_MODE_LABELS, ON_BLOCK_OPTIONS } from "#lib/policy-controls/controls-view.ts"

  let {
    value,
    deploymentDefault,
    onchange,
  }: {
    value: PolicyBlock.OnBlock
    deploymentDefault: PolicyBlock.Mode
    onchange: (value: PolicyBlock.OnBlock) => void
  } = $props()
</script>

<fieldset class="space-y-2">
  <legend class="text-sm font-semibold text-[var(--ellmgate-text)]">When this policy blocks an action</legend>
  <p class="text-xs text-[var(--ellmgate-text-secondary)]">
    The deployment default is <strong>{BLOCK_MODE_LABELS[deploymentDefault]}</strong>. When several policies block the same action, ending the turn wins.
  </p>
  <div class="grid gap-2 md:grid-cols-3">
    {#each ON_BLOCK_OPTIONS as option (option.value)}
      <label
        class="flex cursor-pointer items-start gap-2 rounded-lg border p-3 text-sm transition-colors
          {value === option.value
          ? 'border-[var(--ellmgate-primary)] bg-[color-mix(in_srgb,var(--ellmgate-primary)_8%,transparent)]'
          : 'border-[var(--ellmgate-border)] hover:bg-[color-mix(in_srgb,var(--ellmgate-primary)_6%,transparent)]'}"
      >
        <input
          type="radio"
          name="policy-on-block"
          class="mt-0.5"
          value={option.value}
          checked={value === option.value}
          onchange={() => onchange(option.value)}
        />
        <span class="min-w-0">
          <span class="block font-medium text-[var(--ellmgate-text)]">{option.label}</span>
          <span class="block text-xs text-[var(--ellmgate-text-secondary)]">{option.description}</span>
        </span>
      </label>
    {/each}
  </div>
</fieldset>
