export const ZOOM_RANGE = { min: 0.2, max: 10, step: 0.2, reset: 1 } as const

export type ZoomChord = { key: string; metaKey: boolean; ctrlKey: boolean }

export function holdsZoomModifier(chord: ZoomChord, mac: boolean): boolean {
  return mac ? chord.metaKey : chord.ctrlKey
}

function rawZoomFor(key: string, current: number): number {
  if (key === "0") return ZOOM_RANGE.reset
  if (key === "-") return current - ZOOM_RANGE.step
  if (key === "=" || key === "+") return current + ZOOM_RANGE.step
  return current
}

export function zoomAfterKey(key: string, current: number): number {
  return Math.min(ZOOM_RANGE.max, Math.max(ZOOM_RANGE.min, rawZoomFor(key, current)))
}
