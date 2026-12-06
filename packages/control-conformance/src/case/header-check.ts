import { z } from "zod"

export namespace HeaderCheck {
  export const Schema = z
    .strictObject({
      name: z.string().regex(/^[A-Za-z0-9-]{1,80}$/),
      equals: z.string().max(500).optional(),
      includes: z.string().min(1).max(500).optional(),
      absent: z.literal(true).optional(),
    })
    .refine((check) => [check.equals, check.includes, check.absent].filter((item) => item !== undefined).length === 1, {
      message: "a header check states exactly one of equals, includes or absent",
    })
  export type Check = z.infer<typeof Schema>

  export type Seen = Readonly<Record<string, string>>

  export const NONE: Seen = {}

  export function collect(headers: Headers): Seen {
    return Object.fromEntries([...headers.entries()].map(([name, value]) => [name.toLowerCase(), value]))
  }

  function one(check: Check, seen: Seen, render: (text: string) => string, label: string): string[] {
    const name = check.name.toLowerCase()
    const value = seen[name]
    if (check.absent === true) return value === undefined ? [] : [`${label}header ${name} is present, expected absent`]
    if (value === undefined) return [`${label}header ${name} is missing`]
    if (check.equals !== undefined) {
      const wanted = render(check.equals)
      return value === wanted
        ? []
        : [`${label}header ${name} is ${JSON.stringify(value)}, expected ${JSON.stringify(wanted)}`]
    }
    const needle = render(check.includes ?? "")
    return value.includes(needle)
      ? []
      : [`${label}header ${name} is ${JSON.stringify(value)}, expected it to include ${JSON.stringify(needle)}`]
  }

  export function failures(
    checks: readonly Check[],
    seen: Seen,
    render: (text: string) => string,
    label = "",
  ): string[] {
    return checks.flatMap((check) => one(check, seen, render, label))
  }
}
