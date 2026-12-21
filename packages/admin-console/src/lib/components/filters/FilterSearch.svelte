<script lang="ts">
  import { Search, X } from "@lucide/svelte"

  let {
    value = $bindable(""),
    placeholder = "Search",
    label = "Search",
  }: {
    value?: string
    placeholder?: string
    label?: string
  } = $props()

  let input = $state<HTMLInputElement | null>(null)

  function isTypingTarget(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false
    return target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)
  }

  function handleWindowKeydown(event: KeyboardEvent): void {
    if (event.key !== "/" || event.ctrlKey || event.metaKey || event.altKey) return
    if (isTypingTarget(event.target)) return
    event.preventDefault()
    input?.focus()
  }

  function handleKeydown(event: KeyboardEvent): void {
    if (event.key === "Escape" && value) {
      event.preventDefault()
      value = ""
    }
  }
</script>

<svelte:window onkeydown={handleWindowKeydown} />

<label class="filter-search">
  <Search class="filter-search-icon" strokeWidth={1.9} aria-hidden="true" />
  <span class="sr-only">{label}</span>
  <input
    bind:this={input}
    bind:value
    type="search"
    {placeholder}
    autocomplete="off"
    spellcheck="false"
    onkeydown={handleKeydown}
  />
  {#if value}
    <button type="button" class="filter-search-clear" aria-label="Clear search" onclick={() => { value = ""; input?.focus() }}>
      <X class="h-3.5 w-3.5" strokeWidth={2.25} />
    </button>
  {:else}
    <kbd class="kbd filter-search-kbd" aria-hidden="true">/</kbd>
  {/if}
</label>
