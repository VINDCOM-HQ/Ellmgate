<script lang="ts">
  let {
    checked = $bindable(false),
    disabled = false,
    label = "",
    description = "",
    onchange,
  }: {
    checked?: boolean
    disabled?: boolean
    label?: string
    description?: string
    onchange?: (checked: boolean) => void
  } = $props()

  function handleToggle() {
    if (disabled) return
    checked = !checked
    onchange?.(checked)
  }
</script>

<div class="flex items-center justify-between gap-3">
  {#if label}
    <div class="flex-1 min-w-0">
      <span class="text-sm font-medium text-[var(--ellmgate-text)]">{label}</span>
      {#if description}
        <p class="text-xs text-[var(--ellmgate-text-secondary)] mt-0.5">{description}</p>
      {/if}
    </div>
  {/if}
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={label || "Toggle"}
    {disabled}
    class="toggle {checked ? 'toggle-on' : 'bg-slate-200 dark:bg-slate-600'} {disabled ? 'opacity-50 cursor-not-allowed' : ''}"
    onclick={handleToggle}
  >
    <span
      class="toggle-dot {checked ? 'translate-x-6' : 'translate-x-1'}"
    ></span>
  </button>
</div>
