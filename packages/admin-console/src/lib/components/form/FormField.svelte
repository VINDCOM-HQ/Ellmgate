<script lang="ts">
  import type { Snippet } from "svelte"
  import { untrack } from "svelte"
  import { nextFieldId, setFormFieldContext } from "./field-context"

  let {
    label = "",
    error = "",
    required = false,
    description = "",
    children,
  }: {
    label?: string
    error?: string
    required?: boolean
    description?: string
    children: Snippet
  } = $props()

  const id = nextFieldId(untrack(() => label))
  setFormFieldContext({ id })
</script>

<div class="space-y-1.5">
  {#if label}
    <label for={id} class="block text-sm font-medium text-[var(--ellmgate-text)]">
      {label}
      {#if required}
        <span class="text-[var(--ellmgate-error)] ml-0.5">*</span>
      {/if}
    </label>
  {/if}
  {#if description}
    <p class="text-xs text-[var(--ellmgate-text-secondary)]">{description}</p>
  {/if}
  {@render children()}
  {#if error}
    <p class="text-xs text-[var(--ellmgate-error)] mt-1">{error}</p>
  {/if}
</div>
