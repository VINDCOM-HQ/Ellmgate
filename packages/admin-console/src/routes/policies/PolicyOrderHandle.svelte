<script lang="ts">
  import { ArrowDown, ArrowUp, GripVertical } from "@lucide/svelte"

  let {
    name,
    position,
    total,
    busy = false,
    onmove,
  }: {
    name: string
    position: number
    total: number
    busy?: boolean
    onmove: (delta: number) => void
  } = $props()

  function keyMove(event: KeyboardEvent) {
    if (busy) return
    if (event.key === "ArrowUp" && position > 0) {
      event.preventDefault()
      onmove(-1)
    }
    if (event.key === "ArrowDown" && position < total - 1) {
      event.preventDefault()
      onmove(1)
    }
  }
</script>

<div class="flex items-center gap-1" data-order-handle={position}>
  <span
    class="inline-flex h-8 w-6 cursor-grab items-center justify-center rounded text-[var(--ellmgate-text-secondary)] hover:text-[var(--ellmgate-text)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--ellmgate-primary)]"
    role="button"
    tabindex="0"
    aria-label="Reorder {name}: position {position + 1} of {total}. Use the arrow keys to move it."
    title="Drag to reorder, or focus and use the arrow keys"
    onkeydown={keyMove}
    onclick={(event) => event.stopPropagation()}
  >
    <GripVertical class="h-4 w-4" strokeWidth={1.75} />
  </span>
  <button
    type="button"
    class="btn-ghost p-1"
    aria-label="Move {name} up"
    title="Move up"
    disabled={busy || position === 0}
    onclick={(event) => { event.stopPropagation(); onmove(-1) }}
  >
    <ArrowUp class="h-4 w-4" strokeWidth={1.75} />
  </button>
  <button
    type="button"
    class="btn-ghost p-1"
    aria-label="Move {name} down"
    title="Move down"
    disabled={busy || position === total - 1}
    onclick={(event) => { event.stopPropagation(); onmove(1) }}
  >
    <ArrowDown class="h-4 w-4" strokeWidth={1.75} />
  </button>
</div>
