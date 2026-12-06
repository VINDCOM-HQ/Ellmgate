<script lang="ts">
  import { cn } from "#lib/utils.ts"
  import { getFormFieldContext } from "./field-context"

  let {
    value = $bindable(""),
    placeholder = "",
    rows = 4,
    disabled = false,
    error = false,
    id = undefined,
    class: className = "",
    ...restProps
  }: {
    value?: string
    placeholder?: string
    rows?: number
    disabled?: boolean
    error?: boolean
    id?: string
    class?: string
    [key: string]: unknown
  } = $props()

  const field = getFormFieldContext()
  const controlId = $derived(id ?? field?.id)
</script>

<textarea
  id={controlId}
  aria-invalid={error ? "true" : undefined}
  bind:value
  {placeholder}
  {rows}
  {disabled}
  class={cn(
    "input-field resize-y",
    error && "input-field-error",
    disabled && "input-disabled",
    className,
  )}
  {...restProps}
></textarea>
