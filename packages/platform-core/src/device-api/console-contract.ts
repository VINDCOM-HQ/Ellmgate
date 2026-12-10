import z from "zod"

export namespace ConsoleContract {
  export const CURRENT = 1 as const
  export const HEADER = "x-ellmgate-console-contract"

  export const Advertised = z.coerce.number().int().min(1).max(10_000)

  export function header(): Readonly<Record<string, string>> {
    return { [HEADER]: String(CURRENT) }
  }

  export function fromHeader(value: string | null | undefined): number | undefined {
    if (value === null || value === undefined || value.trim() === "") return undefined
    const parsed = Advertised.safeParse(value.trim())
    return parsed.success ? parsed.data : undefined
  }

  export function consoleIsOlder(advertised: number | undefined, needed: number): boolean {
    return (advertised ?? 0) < needed
  }
}
