<script lang="ts" generics="Value extends string">
  import { Check, ChevronDown, Search, X } from "@lucide/svelte"

  type Option = { value: Value; label: string }

  let {
    label,
    value = $bindable(),
    options,
    defaultValue,
    searchable = false,
    clearable = true,
    prefix = true,
    align = "start",
  }: {
    label: string
    value: Value
    options: readonly Option[]
    defaultValue: Value
    searchable?: boolean
    clearable?: boolean
    prefix?: boolean
    align?: "start" | "end"
  } = $props()

  const menuId = `filter-menu-${Math.random().toString(36).slice(2, 9)}`
  let open = $state(false)
  let query = $state("")
  let root = $state<HTMLDivElement | null>(null)
  let trigger = $state<HTMLButtonElement | null>(null)
  let list = $state<HTMLUListElement | null>(null)
  let searchBox = $state<HTMLInputElement | null>(null)
  let activeIndex = $state(0)

  const active = $derived(value !== defaultValue)
  const selected = $derived(options.find((option) => option.value === value))
  const visible = $derived(
    query.trim() === ""
      ? options
      : options.filter((option) => option.label.toLowerCase().includes(query.trim().toLowerCase())),
  )

  function openMenu(): void {
    open = true
    query = ""
    activeIndex = Math.max(0, options.findIndex((option) => option.value === value))
    queueMicrotask(() => {
      if (searchable) searchBox?.focus()
      else list?.querySelectorAll<HTMLElement>("[role='option']")[activeIndex]?.focus()
    })
  }

  function closeMenu(returnFocus: boolean): void {
    open = false
    if (returnFocus) trigger?.focus()
  }

  function choose(option: Option): void {
    value = option.value
    closeMenu(true)
  }

  function focusOption(index: number): void {
    const items = list?.querySelectorAll<HTMLElement>("[role='option']")
    if (!items || items.length === 0) return
    activeIndex = (index + items.length) % items.length
    items[activeIndex]?.focus()
  }

  function handleMenuKeydown(event: KeyboardEvent): void {
    if (event.key === "Escape") {
      event.preventDefault()
      closeMenu(true)
      return
    }
    if (event.key === "Tab") {
      closeMenu(false)
      return
    }
    if (event.key === "ArrowDown") {
      event.preventDefault()
      focusOption(document.activeElement === searchBox ? 0 : activeIndex + 1)
    } else if (event.key === "ArrowUp") {
      event.preventDefault()
      focusOption(activeIndex - 1)
    } else if (event.key === "Home") {
      event.preventDefault()
      focusOption(0)
    } else if (event.key === "End") {
      event.preventDefault()
      focusOption(visible.length - 1)
    }
  }

  function handleWindowPointer(event: PointerEvent): void {
    if (!open || !(event.target instanceof Node)) return
    if (!root?.contains(event.target)) closeMenu(false)
  }
</script>

<svelte:window onpointerdown={handleWindowPointer} />

<div class="filter-menu" bind:this={root}>
  <button
    bind:this={trigger}
    type="button"
    class="filter-pill"
    class:filter-pill-active={active}
    aria-haspopup="listbox"
    aria-expanded={open}
    aria-controls={menuId}
    onclick={() => (open ? closeMenu(false) : openMenu())}
    onkeydown={(event) => {
      if (event.key === "ArrowDown" && !open) {
        event.preventDefault()
        openMenu()
      }
    }}
  >
    {#if active || !prefix}
      <span class="filter-pill-label">{label}{prefix ? ":" : ""}</span>
      <span class="filter-pill-value">{selected?.label ?? value}</span>
    {:else}
      <span>{label}</span>
    {/if}
    <ChevronDown class="filter-pill-chevron" strokeWidth={2} aria-hidden="true" />
  </button>
  {#if active && clearable}
    <button
      type="button"
      class="filter-pill-clear"
      aria-label="Clear {label} filter"
      onclick={() => {
        value = defaultValue
        trigger?.focus()
      }}
    >
      <X class="h-3 w-3" strokeWidth={2.5} />
    </button>
  {/if}

  {#if open}
    <div class="menu-panel filter-menu-panel animate-scale-in" data-align={align} onkeydown={handleMenuKeydown} role="presentation">
      {#if searchable}
        <div class="filter-menu-search">
          <Search class="h-3.5 w-3.5 shrink-0 text-[var(--ellmgate-text-secondary)]" strokeWidth={2} aria-hidden="true" />
          <input
            bind:this={searchBox}
            bind:value={query}
            type="text"
            placeholder="Filter {label.toLowerCase()}"
            aria-label="Filter {label.toLowerCase()} options"
            autocomplete="off"
          />
        </div>
      {/if}
      <ul bind:this={list} id={menuId} role="listbox" aria-label={label} class="filter-menu-list">
        {#each visible as option, index (option.value)}
          <li
            role="option"
            aria-selected={option.value === value}
            tabindex={index === activeIndex ? 0 : -1}
            class="filter-menu-option"
            onclick={() => choose(option)}
            onkeydown={(event) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault()
                choose(option)
              }
            }}
          >
            <span class="truncate">{option.label}</span>
            {#if option.value === value}
              <Check class="h-3.5 w-3.5 shrink-0 text-[var(--ellmgate-primary)]" strokeWidth={2.25} aria-hidden="true" />
            {/if}
          </li>
        {:else}
          <li class="px-2.5 py-2 text-xs text-[var(--ellmgate-text-secondary)]">No matches</li>
        {/each}
      </ul>
    </div>
  {/if}
</div>
