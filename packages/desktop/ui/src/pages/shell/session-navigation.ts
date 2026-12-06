export type PrefetchPriority = "high" | "low"

export type WarmupStep = { index: number; priority: PrefetchPriority }

export const wrapIndex = (index: number, length: number) => ((index % length) + length) % length

export function stepTarget(count: number, activeIndex: number, offset: number): number | undefined {
  if (count === 0) return undefined
  if (activeIndex === -1) return offset > 0 ? 0 : count - 1
  return wrapIndex(activeIndex + offset, count)
}

export function unseenTarget(
  count: number,
  activeIndex: number,
  offset: number,
  isUnseen: (index: number) => boolean,
): number | undefined {
  if (count === 0) return undefined
  const direction = offset > 0 ? 1 : -1
  const origin = activeIndex !== -1 ? activeIndex : direction > 0 ? -1 : 0
  return Array.from({ length: count }, (_, step) => wrapIndex(origin + direction * (step + 1), count)).find(isUnseen)
}

export function neighbourWarmup(count: number, index: number, offset: number): WarmupStep[] {
  if (count === 0 || offset === 0) return []
  const ahead = wrapIndex(index + 1, count)
  const behind = wrapIndex(index - 1, count)
  const [urgent, relaxed] = offset > 0 ? [ahead, behind] : [behind, ahead]
  return [
    { index: urgent, priority: "high" },
    { index: relaxed, priority: "low" },
  ]
}

export function idleWarmup(count: number, activeIndex: number | undefined): number[] {
  if (activeIndex === undefined) return [0, 1].filter((index) => index < count)
  if (activeIndex === -1) return []
  return [activeIndex + 1, activeIndex - 1].filter((index) => index >= 0 && index < count)
}
