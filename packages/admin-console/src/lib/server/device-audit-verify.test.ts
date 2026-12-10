import { describe, expect, it } from "bun:test"
import { DeviceAuditRecord } from "@vindcom/platform-core/security/device-audit-record"
import { planChain, type VerifiedRecordInput } from "./device-audit-verify"

const KEY = "k".repeat(43)
const OTHER_KEY = "o".repeat(43)
const EMPTY = { sequence: null, hash: null, key: null }

function hash(sequence: number, branch = "a"): string {
  return `${branch}${sequence.toString(16)}`.padEnd(64, "0")
}

function record(sequence: number, overrides: Partial<VerifiedRecordInput> = {}): VerifiedRecordInput {
  return {
    index: sequence,
    sequence,
    hash: hash(sequence),
    prev: sequence === 0 ? DeviceAuditRecord.GENESIS : hash(sequence - 1),
    key: KEY,
    integrityAlert: false,
    ...overrides,
  }
}

describe("planChain", () => {
  it("links a fresh chain from genesis and moves the head to the last record", () => {
    const plan = planChain(EMPTY, [record(0), record(1), record(2)], new Map())
    expect([...plan.links.values()]).toEqual(["chain_start", "linked", "linked"])
    expect(plan.head).toEqual({ sequence: 2, hash: hash(2), key: KEY })
    expect(plan.findings).toEqual([])
  })

  it("links against the stored head and orders the batch by sequence", () => {
    const head = { sequence: 4, hash: hash(4), key: KEY }
    const plan = planChain(head, [record(6, { index: 0 }), record(5, { index: 1 })], new Map())
    expect(plan.links.get(1)).toBe("linked")
    expect(plan.links.get(0)).toBe("linked")
    expect(plan.head.sequence).toBe(6)
  })

  it("reports a chain break once with every broken sequence", () => {
    const head = { sequence: 4, hash: hash(4), key: KEY }
    const plan = planChain(
      head,
      [record(5, { prev: hash(4, "b") }), record(6), record(7, { prev: hash(9) })],
      new Map(),
    )
    expect(plan.findings).toEqual([{ kind: "chain_break", sequences: [5, 7] }])
    expect(plan.head.sequence).toBe(7)
  })

  it("reports a key change, pins the new key and links the records after it", () => {
    const head = { sequence: 4, hash: hash(4), key: KEY }
    const plan = planChain(head, [record(5, { key: OTHER_KEY }), record(6, { key: OTHER_KEY })], new Map())
    expect(plan.links.get(5)).toBe("key_changed")
    expect(plan.links.get(6)).toBe("linked")
    expect(plan.findings).toEqual([{ kind: "key_changed", sequences: [5] }])
    expect(plan.head.key).toBe(OTHER_KEY)
  })

  it("pins a new key without moving the head backwards", () => {
    const head = { sequence: 9, hash: hash(9), key: KEY }
    const plan = planChain(head, [record(0, { key: OTHER_KEY })], new Map())
    expect(plan.head).toEqual({ sequence: 9, hash: hash(9), key: OTHER_KEY })
  })

  it("treats a gap ahead of the head as unlinked without a chain finding", () => {
    const head = { sequence: 4, hash: hash(4), key: KEY }
    const plan = planChain(head, [record(8)], new Map())
    expect(plan.links.get(8)).toBe("unlinked")
    expect(plan.findings).toEqual([])
    expect(plan.head.sequence).toBe(8)
  })

  it("ignores a resent record the console holds with the same hash", () => {
    const head = { sequence: 6, hash: hash(6), key: KEY }
    const plan = planChain(head, [record(5), record(6)], new Map([[5, hash(5)]]))
    expect(plan.findings).toEqual([])
    expect(plan.head).toEqual(head)
  })

  it("reports a fork when a record at a known sequence has another hash", () => {
    const head = { sequence: 6, hash: hash(6), key: KEY }
    const plan = planChain(
      head,
      [record(5, { hash: hash(5, "f") }), record(6, { hash: hash(6, "f") })],
      new Map([[5, hash(5)]]),
    )
    expect(plan.findings).toEqual([{ kind: "chain_break", sequences: [5, 6] }])
    expect(plan.head).toEqual(head)
  })

  it("does not report a fork for a record below the head whose hash the console never held", () => {
    const head = { sequence: 9, hash: hash(9), key: KEY }
    const plan = planChain(head, [record(3)], new Map())
    expect(plan.findings).toEqual([])
  })

  it("counts integrity alerts only for records ahead of the head", () => {
    const head = { sequence: 4, hash: hash(4), key: KEY }
    const plan = planChain(
      head,
      [
        record(3, { integrityAlert: true }),
        record(5, { integrityAlert: true }),
        record(5, { index: 99, integrityAlert: true }),
      ],
      new Map(),
    )
    expect(plan.integrityAlerts).toBe(1)
  })

  it("compares no key while none is pinned", () => {
    const plan = planChain({ sequence: 4, hash: hash(4), key: null }, [record(5, { key: OTHER_KEY })], new Map())
    expect(plan.links.get(5)).toBe("linked")
    expect(plan.head.key).toBe(OTHER_KEY)
  })
})
