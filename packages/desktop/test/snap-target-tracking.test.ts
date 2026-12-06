import { describe, expect, it } from "bun:test"
import type { SnapTargetBounds, SnapTargetPointer } from "../src/bindings"
import { SETTLE_MS, createSnapTargetTracker, type SnapTargetPorts } from "../src/snap-target-tracker"

type Rect = { left: number; top: number; width: number; height: number }

function harness(rect: Rect) {
  const calls: (SnapTargetBounds | null)[] = []
  const world = {
    scale: 1,
    fail: false,
    rect,
    scaleChanged: undefined as (() => void) | undefined,
    pointer: undefined as ((pointer: SnapTargetPointer) => void) | undefined,
    released: { size: 0, viewport: 0, scale: 0, pointer: 0 },
  }
  const ports: SnapTargetPorts = {
    place: async (bounds) => {
      calls.push(bounds)
      if (world.fail) throw new Error("window unavailable")
      return null
    },
    onPointer: async (handler) => {
      world.pointer = handler
      return () => {
        world.released.pointer += 1
      }
    },
    onScaleChanged: async (handler) => {
      world.scaleChanged = handler
      return () => {
        world.released.scale += 1
      }
    },
    observeSize: () => () => {
      world.released.size += 1
    },
    onViewportResize: () => () => {
      world.released.viewport += 1
    },
    scale: () => world.scale,
  }
  const element = { getBoundingClientRect: () => world.rect } as unknown as Element & {
    getBoundingClientRect: () => Rect
  }
  return { calls, world, ports, element }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, SETTLE_MS * 3))

describe("createSnapTargetTracker", () => {
  it("places the target over the button once the layout settles", async () => {
    const { calls, ports, element } = harness({ left: 1142, top: 0, width: 46, height: 44 })
    const stop = createSnapTargetTracker(element, () => undefined, ports)
    expect(calls).toEqual([])
    await settle()
    expect(calls).toEqual([{ x: 1142, y: 0, width: 46, height: 44 }])
    stop()
  })

  it("does not move the target again when nothing changed", async () => {
    const { calls, world, ports, element } = harness({ left: 10, top: 0, width: 46, height: 44 })
    const stop = createSnapTargetTracker(element, () => undefined, ports)
    await settle()
    world.scaleChanged?.()
    await settle()
    expect(calls).toHaveLength(1)
    stop()
  })

  it("moves the target when the window changes to a display with another scale", async () => {
    const { calls, world, ports, element } = harness({ left: 100, top: 0, width: 46, height: 44 })
    const stop = createSnapTargetTracker(element, () => undefined, ports)
    await settle()
    world.scale = 1.5
    world.scaleChanged?.()
    await settle()
    expect(calls.at(-1)).toEqual({ x: 150, y: 0, width: 69, height: 66 })
    stop()
  })

  it("tries again after the native side could not place the target", async () => {
    const { calls, world, ports, element } = harness({ left: 10, top: 0, width: 46, height: 44 })
    world.fail = true
    const stop = createSnapTargetTracker(element, () => undefined, ports)
    await settle()
    world.fail = false
    world.scaleChanged?.()
    await settle()
    expect(calls).toHaveLength(2)
    stop()
  })

  it("passes hover and press from the native target to the page", async () => {
    const { world, ports, element } = harness({ left: 10, top: 0, width: 46, height: 44 })
    const seen: SnapTargetPointer[] = []
    const stop = createSnapTargetTracker(element, (pointer) => seen.push(pointer), ports)
    await settle()
    world.pointer?.("enter")
    world.pointer?.("press")
    expect(seen).toEqual(["enter", "press"])
    stop()
  })

  it("hides the target and stops every listener when tracking ends", async () => {
    const { calls, world, ports, element } = harness({ left: 10, top: 0, width: 46, height: 44 })
    const stop = createSnapTargetTracker(element, () => undefined, ports)
    await settle()
    stop()
    await settle()
    expect(calls.at(-1)).toBeNull()
    expect(world.released).toEqual({ size: 1, viewport: 1, scale: 1, pointer: 1 })
  })
})
