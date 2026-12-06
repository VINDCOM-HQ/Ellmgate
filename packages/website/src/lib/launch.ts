export const COMMUNITY_LAUNCH = {
  at: new Date("2026-12-06T13:00:00Z"),
  label: "7 December 2026, 12am Sydney time",
} as const

export interface Countdown {
  readonly days: number
  readonly hours: number
  readonly minutes: number
  readonly seconds: number
}

export const COUNTDOWN_UNITS: ReadonlyArray<{ readonly key: keyof Countdown; readonly label: string }> = [
  { key: "days", label: "Days" },
  { key: "hours", label: "Hours" },
  { key: "minutes", label: "Mins" },
  { key: "seconds", label: "Secs" },
]

const SECONDS_PER_MINUTE = 60
const SECONDS_PER_HOUR = 60 * SECONDS_PER_MINUTE
const SECONDS_PER_DAY = 24 * SECONDS_PER_HOUR

export function isLaunched(now: Date, launchAt: Date = COMMUNITY_LAUNCH.at): boolean {
  return now.getTime() >= launchAt.getTime()
}

export function countdownTo(launchAt: Date, now: Date): Countdown | null {
  if (isLaunched(now, launchAt)) return null
  const left = Math.ceil((launchAt.getTime() - now.getTime()) / 1000)
  return {
    days: Math.floor(left / SECONDS_PER_DAY),
    hours: Math.floor((left % SECONDS_PER_DAY) / SECONDS_PER_HOUR),
    minutes: Math.floor((left % SECONDS_PER_HOUR) / SECONDS_PER_MINUTE),
    seconds: left % SECONDS_PER_MINUTE,
  }
}

export function formatCountdownUnit(value: number): string {
  return String(value).padStart(2, "0")
}
