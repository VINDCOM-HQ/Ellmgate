<script lang="ts">
  let {
    value = $bindable(""),
    placeholder = "Search...",
    maxWidth = "max-w-sm",
  }: {
    value?: string
    placeholder?: string
    maxWidth?: string
  } = $props()
</script>

<div class="relative {maxWidth}">
  <svg class="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[var(--ellmgate-text-secondary)]" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
    <circle cx="11" cy="11" r="8" /><path d="m21 21-4.3-4.3" />
  </svg>
  <input
    type="text"
    {placeholder}
    class="input-field pl-9 pr-8"
    bind:value
  />
  {#if value}
    <button
      class="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--ellmgate-text-secondary)] hover:text-[var(--ellmgate-text)] transition-colors"
      onclick={() => { value = "" }}
      aria-label="Clear search"
    >
      <svg class="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path d="M6 18L18 6M6 6l12 12"/></svg>
    </button>
  {/if}
</div>
