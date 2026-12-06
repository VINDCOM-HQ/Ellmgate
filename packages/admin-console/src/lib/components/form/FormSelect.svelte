<script lang="ts">
  import type { Snippet } from "svelte"
  import { cn } from "#lib/utils.ts"
  import { getFormFieldContext } from "./field-context"

  let {
    value = $bindable(""),
    disabled = false,
    error = false,
    id = undefined,
    class: className = "",
    children,
    ...restProps
  }: {
    value?: string
    disabled?: boolean
    error?: boolean
    id?: string
    class?: string
    children: Snippet
    [key: string]: unknown
  } = $props()

  const field = getFormFieldContext()
  const controlId = $derived(id ?? field?.id)
</script>

<select
  id={controlId}
  aria-invalid={error ? "true" : undefined}
  bind:value
  {disabled}
  class={cn(
    "select-field",
    error && "input-field-error",
    disabled && "input-disabled",
    className,
  )}
  {...restProps}
>
  {@render children()}
</select>
