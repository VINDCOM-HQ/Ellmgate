<script lang="ts">
  import { cn } from "#lib/utils.ts"
  import { getFormFieldContext } from "./field-context"

  let {
    value = $bindable(""),
    type = "text",
    placeholder = "",
    disabled = false,
    error = false,
    id = undefined,
    class: className = "",
    ...restProps
  }: {
    value?: string
    type?: string
    placeholder?: string
    disabled?: boolean
    error?: boolean
    id?: string
    class?: string
    [key: string]: unknown
  } = $props()

  const field = getFormFieldContext()
  const controlId = $derived(id ?? field?.id)
</script>

<input
  {type}
  id={controlId}
  aria-invalid={error ? "true" : undefined}
  bind:value
  {placeholder}
  {disabled}
  class={cn(
    "input-field",
    error && "input-field-error",
    disabled && "input-disabled",
    className,
  )}
  {...restProps}
/>
