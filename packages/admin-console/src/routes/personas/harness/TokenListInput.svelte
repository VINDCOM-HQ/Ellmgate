<script lang="ts">
  import { X } from "@lucide/svelte"

  let {
    id,
    label,
    values,
    suggestions = [],
    placeholder = "",
    describedby,
    onchange,
  }: {
    id: string
    label: string
    values: readonly string[]
    suggestions?: readonly string[]
    placeholder?: string
    describedby?: string
    onchange: (values: string[]) => void
  } = $props()

  let draft = $state("")
  const offered = $derived(suggestions.filter((suggestion) => !values.includes(suggestion)))

  function add() {
    const value = draft.trim()
    if (value === "" || values.includes(value)) {
      draft = ""
      return
    }
    onchange([...values, value])
    draft = ""
  }

  function onkeydown(event: KeyboardEvent) {
    if (event.key !== "Enter") return
    event.preventDefault()
    add()
  }
</script>

<div class="space-y-2">
  {#if values.length > 0}
    <ul class="flex flex-wrap gap-1.5" aria-label={`${label}: selected`}>
      {#each values as value (value)}
        <li class="token-chip">
          <span class="min-w-0 break-all font-mono text-xs">{value}</span>
          <button type="button" class="token-chip-remove" aria-label={`Remove ${value} from ${label.toLowerCase()}`} onclick={() => onchange(values.filter((entry) => entry !== value))}>
            <X class="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </li>
      {/each}
    </ul>
  {/if}
  <div class="flex flex-wrap items-center gap-2">
    <input
      {id}
      type="text"
      class="input-field max-w-sm font-mono text-sm"
      list={offered.length > 0 ? `${id}-options` : undefined}
      aria-describedby={describedby}
      autocomplete="off"
      spellcheck="false"
      {placeholder}
      bind:value={draft}
      {onkeydown}
    />
    <button type="button" class="btn-secondary" onclick={add} disabled={draft.trim() === ""}>Add</button>
    {#if offered.length > 0}
      <datalist id={`${id}-options`}>
        {#each offered as option (option)}<option value={option}></option>{/each}
      </datalist>
    {/if}
  </div>
</div>

<style>
  .token-chip {
    display: inline-flex;
    max-width: 100%;
    align-items: center;
    gap: 0.25rem;
    border: 1px solid var(--border);
    border-radius: 999px;
    background: var(--muted);
    padding: 0.125rem 0.25rem 0.125rem 0.625rem;
    color: var(--foreground);
  }

  .token-chip-remove {
    display: inline-flex;
    border-radius: 999px;
    padding: 0.125rem;
    color: var(--muted-foreground);
  }

  .token-chip-remove:hover {
    color: var(--destructive);
  }

  .token-chip-remove:focus-visible {
    outline: 2px solid var(--ring);
    outline-offset: 1px;
  }
</style>
