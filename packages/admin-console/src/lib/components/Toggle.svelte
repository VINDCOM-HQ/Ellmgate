<script lang="ts">
  let {
    checked = $bindable(false),
    disabled = false,
    label = "",
    onchange,
  }: {
    checked?: boolean
    disabled?: boolean
    label?: string
    onchange?: (checked: boolean) => void
  } = $props()

  function handleClick() {
    if (disabled) return
    checked = !checked
    onchange?.(checked)
  }
</script>

<button
  type="button"
  role="switch"
  aria-checked={checked}
  aria-label={label}
  class="toggle {checked ? 'toggle-on' : 'bg-slate-200 dark:bg-slate-600'}"
  {disabled}
  class:opacity-50={disabled}
  class:cursor-not-allowed={disabled}
  onclick={handleClick}
>
  <span class="toggle-dot {checked ? 'translate-x-6' : 'translate-x-1'}"></span>
</button>
