<script lang="ts">
  let {
    checked = $bindable(false),
    disabled = false,
    label = "",
    id,
    describedby,
    onchange,
  }: {
    checked?: boolean
    disabled?: boolean
    label?: string
    id?: string
    describedby?: string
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
  {id}
  aria-describedby={describedby}
  aria-checked={checked}
  aria-label={label}
  class="toggle {checked ? 'toggle-on' : 'toggle-off'}"
  {disabled}
  class:opacity-50={disabled}
  class:cursor-not-allowed={disabled}
  onclick={handleClick}
>
  <span class="toggle-dot {checked ? 'translate-x-6' : 'translate-x-1'}"></span>
</button>
