import { describe, expect, it } from "bun:test"
import {
  decodeActivationCursor,
  decodeUserCursor,
  encodeActivationCursor,
  encodeUserCursor,
  activationFilterKey,
} from "./page-cursor"

const ID = "6f1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f"
const AT = "2027-01-15T08:00:00.123456Z"
const FILTER = activationFilterKey({ status: "active", attestation: "attestable" })

function rewrite(cursor: string, change: (value: Record<string, unknown>) => Record<string, unknown>): string {
  const value = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as Record<string, unknown>
  return Buffer.from(JSON.stringify(change(value)), "utf8").toString("base64url")
}

describe("activation cursors", () => {
  it("round-trips a microsecond position for the same filters", () => {
    const cursor = encodeActivationCursor(FILTER, { t: AT, id: ID })
    expect(cursor).toMatch(/^[A-Za-z0-9_-]+$/)
    expect(decodeActivationCursor(cursor, FILTER)).toEqual({ t: AT, id: ID })
  })

  it("refuses a cursor issued for other filters", () => {
    const cursor = encodeActivationCursor(FILTER, { t: AT, id: ID })
    expect(decodeActivationCursor(cursor, activationFilterKey({ status: "active", attestation: "non_windows" }))).toBe(
      null,
    )
    expect(decodeActivationCursor(cursor, activationFilterKey({}))).toBeNull()
  })

  it("refuses tampered, re-encoded, impossible or foreign-shaped cursors", () => {
    const cursor = encodeActivationCursor(FILTER, { t: AT, id: ID })
    const tampered = [
      rewrite(cursor, (value) => ({ ...value, id: "../../etc" })),
      rewrite(cursor, (value) => ({ ...value, t: "2027-02-30T08:00:00.000000Z" })),
      rewrite(cursor, (value) => ({ ...value, t: "2027-01-15T08:00:00Z" })),
      rewrite(cursor, (value) => ({ ...value, tenantId: ID })),
      rewrite(cursor, (value) => ({ ...value, v: 2 })),
      rewrite(cursor, (value) => ({ id: value.id, t: value.t, q: value.q, v: value.v, k: value.k })),
      `${cursor}A`,
      cursor.slice(1),
      "not-json",
      Buffer.from("[]").toString("base64url"),
      encodeUserCursor("refused", ID),
    ]
    for (const candidate of tampered) expect(decodeActivationCursor(candidate, FILTER)).toBeNull()
  })

  it("keys filters by every value that changes the result set", () => {
    const keys = new Set([
      activationFilterKey({}),
      activationFilterKey({ status: "active" }),
      activationFilterKey({ status: "active", attestation: "attestable" }),
      activationFilterKey({ tokenId: ID }),
    ])
    expect(keys.size).toBe(4)
  })
})

describe("user cursors", () => {
  it("round-trips the last user id for the same tier and refuses other tiers", () => {
    const cursor = encodeUserCursor("refused", ID)
    expect(decodeUserCursor(cursor, "refused")).toBe(ID)
    expect(decodeUserCursor(cursor, "asserted")).toBeNull()
    expect(
      decodeUserCursor(
        rewrite(cursor, (value) => ({ ...value, id: "x" })),
        "refused",
      ),
    ).toBeNull()
    expect(decodeUserCursor(encodeActivationCursor(FILTER, { t: AT, id: ID }), "refused")).toBeNull()
  })
})
