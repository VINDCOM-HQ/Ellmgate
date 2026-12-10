import z from "zod"

export namespace EngineContract {
  export const CURRENT = 2 as const
  export const HEADER = "x-ellmgate-config-contract"

  export const Reported = z.coerce.number().int().min(0).max(10_000)

  export function fromHeader(value: string | null | undefined): number | undefined {
    if (value === null || value === undefined || value.trim() === "") return undefined
    const parsed = Reported.safeParse(value.trim())
    return parsed.success ? parsed.data : undefined
  }

  export function isOutdated(reported: number | undefined): boolean {
    return (reported ?? 0) < CURRENT
  }
}
