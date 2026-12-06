import type { EventFrame } from "@ellmgate-ai/sdk"

export type RoutedEvent = { directory: string; frame: EventFrame }

type BatcherOptions = {
  deliver: (events: readonly RoutedEvent[]) => void
  frameMs?: number
  now?: () => number
}

const FRAME_MS = 16

export function coalesceKey(directory: string, frame: EventFrame) {
  if (frame.event === "session.activity.changed")
    return `session.activity.changed:${directory}:${frame.data.activity.sessionId}`
  if (frame.event === "message.block.changed") {
    const { messageId, id } = frame.data.block
    return `message.block.changed:${directory}:${messageId}:${id}`
  }
  return undefined
}

export function createEventBatcher(options: BatcherOptions) {
  const frameMs = options.frameMs ?? FRAME_MS
  const now = options.now ?? Date.now
  const pending: { slots: (RoutedEvent | undefined)[]; byKey: Map<string, number> } = { slots: [], byKey: new Map() }
  const timing = { handle: undefined as ReturnType<typeof setTimeout> | undefined, lastFlush: 0 }

  const flush = () => {
    if (timing.handle) clearTimeout(timing.handle)
    timing.handle = undefined
    if (pending.slots.length === 0) return
    const ready = pending.slots.filter((slot): slot is RoutedEvent => !!slot)
    pending.slots = []
    pending.byKey = new Map()
    timing.lastFlush = now()
    options.deliver(ready)
  }

  const schedule = () => {
    if (timing.handle) return
    timing.handle = setTimeout(flush, Math.max(0, frameMs - (now() - timing.lastFlush)))
  }

  const push = (event: RoutedEvent) => {
    const key = coalesceKey(event.directory, event.frame)
    if (key) {
      const previous = pending.byKey.get(key)
      if (previous !== undefined) pending.slots[previous] = undefined
      pending.byKey.set(key, pending.slots.length)
    }
    pending.slots.push(event)
    schedule()
  }

  return { push, flush, size: () => pending.slots.filter(Boolean).length }
}
