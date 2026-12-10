<script lang="ts" module>
  export interface FleetMenuItem {
    readonly id: string
    readonly label: string
    readonly hint?: string
    readonly destructive?: boolean
    readonly disabled?: boolean
    readonly onselect: () => void
  }
</script>

<script lang="ts">
  import { tick } from "svelte"
  import { Ellipsis } from "@lucide/svelte"

  let { label = "More actions", items }: { label?: string; items: readonly FleetMenuItem[] } = $props()

  const uid = $props.id()
  const menuId = `fleet-menu-${uid}`
  let open = $state(false)
  let trigger = $state<HTMLButtonElement | null>(null)
  let menu = $state<HTMLDivElement | null>(null)

  function menuItems(): HTMLButtonElement[] {
    return menu ? [...menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not([disabled])')] : []
  }

  async function show(focus: "first" | "last"): Promise<void> {
    open = true
    await tick()
    const entries = menuItems()
    const target = focus === "first" ? entries[0] : entries[entries.length - 1]
    if (target) target.focus()
    else menu?.focus()
  }

  function close(returnFocus: boolean): void {
    open = false
    if (returnFocus) trigger?.focus()
  }

  function onTriggerKeydown(event: KeyboardEvent): void {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault()
      void show(event.key === "ArrowDown" ? "first" : "last")
    }
  }

  function onMenuKeydown(event: KeyboardEvent): void {
    const entries = menuItems()
    const index = entries.findIndex((entry) => entry === document.activeElement)
    if (event.key === "Escape") {
      event.preventDefault()
      close(true)
    } else if (event.key === "Tab") {
      close(false)
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault()
      if (entries.length === 0) return
      const step = event.key === "ArrowDown" ? 1 : -1
      entries[(index + step + entries.length) % entries.length]?.focus()
    } else if (event.key === "Home" || event.key === "End") {
      event.preventDefault()
      entries[event.key === "Home" ? 0 : entries.length - 1]?.focus()
    }
  }

  function onWindowPointerDown(event: PointerEvent): void {
    if (!open) return
    const target = event.target
    if (target instanceof Node && (menu?.contains(target) || trigger?.contains(target))) return
    close(false)
  }

  function choose(item: FleetMenuItem): void {
    close(true)
    item.onselect()
  }
</script>

<svelte:window onpointerdown={onWindowPointerDown} />

<div class="relative">
  <button
    bind:this={trigger}
    type="button"
    class="icon-btn"
    aria-label={label}
    title={label}
    aria-haspopup="menu"
    aria-expanded={open}
    aria-controls={open ? menuId : undefined}
    onclick={() => (open ? close(false) : void show("first"))}
    onkeydown={onTriggerKeydown}
  >
    <Ellipsis class="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
  </button>

  {#if open}
    <div
      bind:this={menu}
      id={menuId}
      role="menu"
      tabindex="-1"
      aria-label={label}
      class="fleet-menu animate-scale-in"
      onkeydown={onMenuKeydown}
    >
      {#each items as item (item.id)}
        <button
          type="button"
          role="menuitem"
          class="fleet-menu-item"
          data-destructive={item.destructive ? "true" : undefined}
          disabled={item.disabled}
          onclick={() => choose(item)}
        >
          <span class="block text-sm font-medium">{item.label}</span>
          {#if item.hint}
            <span class="fleet-menu-hint">{item.hint}</span>
          {/if}
        </button>
      {/each}
    </div>
  {/if}
</div>

<style>
  .fleet-menu {
    position: absolute;
    right: 0;
    top: calc(100% + 0.375rem);
    z-index: 40;
    width: 18rem;
    padding: 0.25rem;
    border-radius: var(--radius);
    border: 1px solid var(--ellmgate-border);
    background: var(--ellmgate-surface);
    box-shadow:
      0 2px 6px color-mix(in srgb, var(--ellmgate-sidebar) 8%, transparent),
      0 24px 56px -20px color-mix(in srgb, var(--ellmgate-sidebar) 35%, transparent);
    transform-origin: top right;
  }

  :global(.dark) .fleet-menu {
    background: color-mix(in srgb, var(--ellmgate-surface) 92%, var(--ellmgate-text));
  }

  .fleet-menu-item {
    display: block;
    width: 100%;
    text-align: left;
    padding: 0.5rem 0.625rem;
    border-radius: 0.375rem;
    color: var(--ellmgate-text);
  }

  .fleet-menu-item[data-destructive="true"] {
    color: var(--ellmgate-error);
  }

  .fleet-menu-item:not(:disabled):hover,
  .fleet-menu-item:not(:disabled):focus-visible {
    background: color-mix(in srgb, var(--ellmgate-text) 7%, transparent);
    outline: none;
  }

  .fleet-menu-item[data-destructive="true"]:not(:disabled):hover,
  .fleet-menu-item[data-destructive="true"]:not(:disabled):focus-visible {
    background: color-mix(in srgb, var(--ellmgate-error) 10%, transparent);
  }

  .fleet-menu-item:disabled {
    cursor: not-allowed;
    color: var(--ellmgate-text-secondary);
  }

  .fleet-menu-hint {
    display: block;
    margin-top: 0.125rem;
    font-size: 0.75rem;
    line-height: 1rem;
    color: var(--ellmgate-text-secondary);
  }
</style>
