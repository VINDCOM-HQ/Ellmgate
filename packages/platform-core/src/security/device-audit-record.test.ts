import { describe, expect, it } from "bun:test"
import { z } from "zod"
import { DeviceAuditRecord } from "./device-audit-record"

const Vectors = z.object({
  publicKey: z.string(),
  deviceId: z.string(),
  records: z.array(
    z.object({ sequence: z.number(), prev: z.string(), line: z.string(), hash: z.string(), body: z.string() }),
  ),
  invalid: z.array(z.object({ name: z.string(), line: z.string(), problem: z.string() })),
})

const vectors = Vectors.parse(await Bun.file(new URL("./device-audit-record.vectors.json", import.meta.url)).json())

function checked(line: string) {
  const result = DeviceAuditRecord.check(line)
  if (!result.ok) throw new Error(`vector failed: ${result.problem}`)
  return result
}

describe("DeviceAuditRecord.check", () => {
  it("accepts every shared vector and returns its hash and fields", () => {
    for (const record of vectors.records) {
      const result = checked(record.line)
      expect(result.hash).toBe(record.hash)
      expect(result.fields.sequence).toBe(record.sequence)
      expect(result.fields.prev).toBe(record.prev)
      expect(result.fields.key).toBe(vectors.publicKey)
      expect(result.fields.deviceId).toBe(vectors.deviceId)
    }
  })

  it("splits a line back into the exact signed body", () => {
    for (const record of vectors.records) {
      expect(DeviceAuditRecord.split(record.line)?.body).toBe(record.body)
    }
  })

  it("refuses every invalid vector with its problem", () => {
    for (const invalid of vectors.invalid) {
      const result = DeviceAuditRecord.check(invalid.line)
      const problem: string = result.ok ? "" : result.problem
      expect({ name: invalid.name, ok: result.ok, problem }).toEqual({
        name: invalid.name,
        ok: false,
        problem: invalid.problem,
      })
    }
  })

  it("refuses a line over the record limit", () => {
    const first = vectors.records[0]?.line ?? ""
    const padded = first.replace('"toolName":"bash"', `"toolName":"${"x".repeat(DeviceAuditRecord.MAX_LINE_BYTES)}"`)
    expect(DeviceAuditRecord.check(padded)).toEqual({ ok: false, problem: "oversized" })
  })

  it("refuses fields out of the canonical order", () => {
    const first = vectors.records[0]?.line ?? ""
    const reordered = first.replace('{"v":1,"deviceId"', '{"deviceId"')
    expect(DeviceAuditRecord.check(reordered)).toEqual({ ok: false, problem: "malformed" })
  })
})

describe("DeviceAuditRecord.link", () => {
  const [first, second, third] = vectors.records.map((record) => checked(record.line).fields)
  const head = (sequence: number, hash: string) => ({ sequence, hash, key: vectors.publicKey })

  it("links consecutive records and starts a chain at the genesis hash", () => {
    if (!first || !second || !third) throw new Error("vectors missing")
    expect(DeviceAuditRecord.link(null, first)).toBe("chain_start")
    expect(DeviceAuditRecord.link(head(41, vectors.records[0]?.hash ?? ""), second)).toBe("linked")
    expect(DeviceAuditRecord.link(head(42, vectors.records[1]?.hash ?? ""), third)).toBe("linked")
  })

  it("reports a broken link, a missing predecessor and a changed key", () => {
    if (!second) throw new Error("vectors missing")
    expect(DeviceAuditRecord.link(head(41, "f".repeat(64)), second)).toBe("chain_break")
    expect(DeviceAuditRecord.link(head(39, vectors.records[0]?.hash ?? ""), second)).toBe("unlinked")
    expect(DeviceAuditRecord.link(null, second)).toBe("unlinked")
    expect(
      DeviceAuditRecord.link({ sequence: 41, hash: vectors.records[0]?.hash ?? "", key: "k".repeat(43) }, second),
    ).toBe("key_changed")
  })
})
