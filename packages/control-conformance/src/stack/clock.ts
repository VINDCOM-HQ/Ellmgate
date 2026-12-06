export const CLOCK_PARTS = ["console", "gateway", "engine"] as const
export type ClockPart = (typeof CLOCK_PARTS)[number]

export type ClockDriver = {
  readonly part: ClockPart
  readonly missing: string | null
  readonly apply: (offsetMs: number) => Promise<void>
}

export type ClockStore = {
  readonly offsetMs: () => number
  readonly save: (offsetMs: number) => void
}

export const TIME_BASED_DOCS = "the Clock step in packages/control-conformance/README.md"

export function pendingDriver(part: ClockPart, reason: string): ClockDriver {
  return {
    part,
    missing: reason,
    apply: async () => {
      throw new Error(`the ${part} has no test clock: ${reason}`)
    },
  }
}

export function missingParts(drivers: readonly ClockDriver[]): string[] {
  const named = CLOCK_PARTS.filter((part) => !drivers.some((driver) => driver.part === part)).map(
    (part) => `the ${part} has no clock driver`,
  )
  const pending = drivers.flatMap((driver) =>
    driver.missing === null ? [] : [`the ${driver.part}: ${driver.missing}`],
  )
  return [...named, ...pending]
}

export async function advanceClock(
  drivers: readonly ClockDriver[],
  store: ClockStore,
  advanceMs: number,
): Promise<number> {
  if (advanceMs <= 0) throw new Error("a clock only moves forward")
  const missing = missingParts(drivers)
  if (missing.length > 0)
    throw new Error(`the stack clock cannot move, because ${missing.join("; ")} (see ${TIME_BASED_DOCS})`)
  const next = store.offsetMs() + advanceMs
  for (const part of CLOCK_PARTS) {
    for (const driver of drivers.filter((item) => item.part === part)) await driver.apply(next)
  }
  store.save(next)
  return next
}
