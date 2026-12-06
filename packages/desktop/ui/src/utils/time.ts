const SECOND_MS = 1000

const UNITS = [
  { suffix: "d", seconds: 86_400 },
  { suffix: "h", seconds: 3_600 },
  { suffix: "m", seconds: 60 },
] as const

export function getRelativeTime(dateString: string, nowMs: number = Date.now()): string {
  const elapsedSeconds = Math.floor((nowMs - new Date(dateString).getTime()) / SECOND_MS)
  const unit = UNITS.find((candidate) => elapsedSeconds >= candidate.seconds)
  if (!unit) return "Just now"
  return `${Math.floor(elapsedSeconds / unit.seconds)}${unit.suffix} ago`
}
