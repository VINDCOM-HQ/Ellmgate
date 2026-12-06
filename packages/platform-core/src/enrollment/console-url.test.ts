import { describe, expect, test } from "bun:test"
import path from "path"
import z from "zod"
import { FixtureUrl } from "../testing/credential-fixtures"
import { ConsoleUrl } from "./console-url"

const FIXTURE = path.join(import.meta.dir, "../../test/fixtures/enrollment/console-url.json")

const Case = z.union([
  z.strictObject({ name: z.string(), input: FixtureUrl, canonical: z.string() }),
  z.strictObject({ name: z.string(), input: FixtureUrl, error: ConsoleUrl.ErrorCode }),
])

const cases = z.array(Case).parse(await Bun.file(FIXTURE).json())

describe("ConsoleUrl golden fixtures", () => {
  test("cover every rejection reason", () => {
    const codes = new Set(cases.flatMap((entry) => ("error" in entry ? [entry.error] : [])))
    expect([...codes].sort()).toEqual([...ConsoleUrl.ErrorCode.options].sort())
  })

  for (const entry of cases) {
    test(entry.name, () => {
      const result = ConsoleUrl.canonicalise(entry.input)
      if ("canonical" in entry) {
        expect(result).toEqual({ ok: true, url: entry.canonical })
        expect(ConsoleUrl.canonicalise(entry.canonical)).toEqual({ ok: true, url: entry.canonical })
        expect(ConsoleUrl.isCanonical(entry.canonical)).toBe(true)
      } else {
        expect(result).toEqual({ ok: false, error: entry.error })
      }
    })
  }
})

describe("ConsoleUrl", () => {
  test("normalise returns the canonical form and throws a coded error otherwise", () => {
    expect(ConsoleUrl.normalise("HTTPS://Console.Example.com:443/")).toBe("https://console.example.com")
    expect(() => ConsoleUrl.normalise("https://admin@console.example.com")).toThrow(ConsoleUrl.InvalidConsoleUrl)
    try {
      ConsoleUrl.normalise("ftp://console.example.com")
    } catch (error) {
      expect(error instanceof ConsoleUrl.InvalidConsoleUrl && error.code).toBe("scheme")
    }
  })

  test("non-canonical input is not canonical", () => {
    expect(ConsoleUrl.isCanonical("https://console.example.com/")).toBe(false)
    expect(ConsoleUrl.isCanonical("https://bücher.example")).toBe(false)
    expect(ConsoleUrl.isCanonical("not a url")).toBe(false)
  })

  test("Zod schemas validate canonical urls and canonicalise input", () => {
    expect(ConsoleUrl.Canonical.safeParse("https://console.example.com").success).toBe(true)
    expect(ConsoleUrl.Canonical.safeParse("https://console.example.com/").success).toBe(false)
    expect(ConsoleUrl.Input.parse(" https://Console.Example.com/ ")).toBe("https://console.example.com")
    expect(ConsoleUrl.Input.safeParse("https://console.example.com/?q=1").success).toBe(false)
  })
})
