<script lang="ts" generics="T extends string">
  let {
    name,
    options,
    value,
    onselect,
  }: {
    name: string
    options: readonly { readonly value: T; readonly label: string; readonly description: string }[]
    value: T
    onselect: (value: T) => void
  } = $props()
</script>

<div class="grid grid-cols-1 gap-3 sm:grid-cols-2" role="group" aria-label={name}>
  {#each options as option (option.value)}
    {@const selected = option.value === value}
    <button
      type="button"
      class="rounded-lg border p-4 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] {selected
        ? 'border-[var(--primary)] bg-[color-mix(in_srgb,var(--primary)_8%,transparent)]'
        : 'border-[var(--ellmgate-border)] hover:border-[var(--ring)]'}"
      aria-pressed={selected}
      onclick={() => onselect(option.value)}
    >
      <span class="flex items-center justify-between gap-2">
        <span class="text-sm font-semibold text-[var(--ellmgate-text)]">{option.label}</span>
        <span
          class="h-4 w-4 shrink-0 rounded-full border-2 {selected
            ? 'border-[var(--primary)] bg-[var(--primary)] shadow-[inset_0_0_0_2px_var(--card)]'
            : 'border-[var(--ellmgate-border)]'}"
          aria-hidden="true"
        ></span>
      </span>
      <span class="mt-1 block text-xs text-[var(--ellmgate-text-secondary)]">{option.description}</span>
    </button>
  {/each}
</div>
