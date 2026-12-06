import { describe, expect, test } from "bun:test"
import path from "path"
import z from "zod"
import { TrustedCa } from "./trusted-ca"

const FIXTURE = path.join(import.meta.dir, "../../test/fixtures/network-proxy/trusted-ca.json")

const PemCase = z.union([
  z.strictObject({ name: z.string(), input: z.string(), canonical: z.string() }),
  z.strictObject({ name: z.string(), input: z.string(), error: TrustedCa.PemErrorCode }),
])
const ListCase = z.union([
  z.strictObject({ name: z.string(), input: z.unknown(), canonical: z.array(z.string()) }),
  z.strictObject({ name: z.string(), input: z.unknown(), error: z.literal(true) }),
])
const fixture = z
  .strictObject({ pems: z.array(PemCase), lists: z.array(ListCase) })
  .parse(await Bun.file(FIXTURE).json())

describe("TrustedCa PEM golden fixtures", () => {
  test("cover every rejection reason", () => {
    const codes = new Set(fixture.pems.flatMap((entry) => ("error" in entry ? [entry.error] : [])))
    expect([...codes].sort()).toEqual([...TrustedCa.PemErrorCode.options].sort())
  })

  for (const entry of fixture.pems) {
    test(entry.name, () => {
      const result = TrustedCa.canonicalisePem(entry.input)
      if ("canonical" in entry) {
        expect(result).toEqual({ ok: true, value: entry.canonical })
        expect(TrustedCa.canonicalisePem(entry.canonical)).toEqual({ ok: true, value: entry.canonical })
      } else {
        expect(result).toEqual({ ok: false, error: entry.error })
      }
    })
  }
})

describe("TrustedCa.PemList golden fixtures", () => {
  for (const entry of fixture.lists) {
    test(entry.name, () => {
      const result = TrustedCa.PemList.safeParse(entry.input)
      if ("canonical" in entry) {
        expect(result.success).toBe(true)
        expect(result.data).toEqual(entry.canonical)
      } else {
        expect(result.success).toBe(false)
      }
    })
  }
})
