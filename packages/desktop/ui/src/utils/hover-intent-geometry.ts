export type Point = { readonly x: number; readonly y: number }

export type Bounds = Pick<DOMRect, "left" | "right" | "top" | "bottom">

export type HoverTuning = {
  readonly delay: number
  readonly tolerance: number
  readonly edge: number
}

export type HoverDecision = {
  readonly delay: number
  readonly paused: Point | undefined
}

export const containsPoint = (bounds: Bounds, point: Point) =>
  point.x >= bounds.left && point.x <= bounds.right && point.y >= bounds.top && point.y <= bounds.bottom

const gradient = (from: Point, to: Point) => (to.y - from.y) / (to.x - from.x)

const samePoint = (a: Point | undefined, b: Point) => !!a && a.x === b.x && a.y === b.y

export function steersIntoSubmenu(start: Point, end: Point, bounds: Bounds, tolerance: number) {
  const topCorner = { x: bounds.right, y: bounds.top - tolerance }
  const bottomCorner = { x: bounds.right, y: bounds.bottom + tolerance }
  const narrowsTop = gradient(end, topCorner) < gradient(start, topCorner)
  const narrowsBottom = gradient(end, bottomCorner) > gradient(start, bottomCorner)
  return narrowsTop && narrowsBottom
}

export function decideHoverDelay(
  trail: readonly Point[],
  bounds: Bounds,
  paused: Point | undefined,
  tuning: HoverTuning,
): HoverDecision {
  const immediate = { delay: 0, paused }
  const latest = trail.at(-1)
  const earliest = trail[0]
  if (trail.length < 2 || !latest || !earliest) return immediate
  if (!containsPoint(bounds, earliest)) return immediate
  if (samePoint(paused, latest)) return immediate
  const hugsEdge = bounds.right - latest.x <= tuning.edge
  if (hugsEdge || steersIntoSubmenu(earliest, latest, bounds, tuning.tolerance)) {
    return { delay: tuning.delay, paused: latest }
  }
  return { delay: 0, paused: undefined }
}

export const appendToTrail = (trail: readonly Point[], point: Point, limit: number): readonly Point[] =>
  [...trail, point].slice(-limit)
