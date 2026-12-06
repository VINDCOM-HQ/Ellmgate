import { useDragDropContext, type Transformer } from "@thisbeyond/solid-dnd"
import type { JSXElement } from "solid-js"

type LockedAxis = "x" | "y"

export const draggedItemId = (event: unknown): string | undefined => {
  if (typeof event !== "object" || event === null || !("draggable" in event)) return undefined
  const candidate = event.draggable
  if (typeof candidate !== "object" || candidate === null || !("id" in candidate)) return undefined
  return typeof candidate.id === "string" ? candidate.id : undefined
}

const axisLock = (axis: LockedAxis): Transformer => ({
  id: `axis-lock-${axis}`,
  order: 100,
  callback: (transform) => ({ ...transform, [axis]: 0 }),
})

function useAxisLock(axis: LockedAxis) {
  const context = useDragDropContext()
  if (!context) return
  const [, actions] = context
  const lock = axisLock(axis)
  actions.onDragStart((event) => {
    const id = draggedItemId(event)
    if (id) actions.addTransformer("draggables", id, lock)
  })
  actions.onDragEnd((event) => {
    const id = draggedItemId(event)
    if (id) actions.removeTransformer("draggables", id, lock.id)
  })
}

export const LockDragHorizontal = (): JSXElement => {
  useAxisLock("x")
  return null
}
