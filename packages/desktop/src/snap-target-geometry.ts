import type { SnapTargetBounds, SnapTargetPointer } from "./bindings"

export type ViewportRect = Readonly<{ left: number; top: number; width: number; height: number }>

export function physicalBounds(rect: ViewportRect, scale: number): SnapTargetBounds | null {
  if (!Number.isFinite(scale) || scale <= 0 || rect.width <= 0 || rect.height <= 0) return null
  const x = Math.max(0, Math.round(rect.left * scale))
  const y = Math.max(0, Math.round(rect.top * scale))
  const right = Math.round((rect.left + rect.width) * scale)
  const bottom = Math.round((rect.top + rect.height) * scale)
  if (right <= x || bottom <= y) return null
  return { x, y, width: right - x, height: bottom - y }
}

export function sameBounds(first: SnapTargetBounds | null, second: SnapTargetBounds | null): boolean {
  if (!first || !second) return first === second
  return first.x === second.x && first.y === second.y && first.width === second.width && first.height === second.height
}

export function hoverOf(pointer: SnapTargetPointer): Readonly<{ hovered: boolean; pressed: boolean }> {
  return { hovered: pointer !== "leave", pressed: pointer === "press" }
}
