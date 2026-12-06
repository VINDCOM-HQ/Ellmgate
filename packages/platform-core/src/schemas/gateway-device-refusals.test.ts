import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"
import { GatewayDeviceRefusals } from "./gateway-device-refusals"

const EVENT = {
  userId: "a1b2c3d4-0000-4000-8000-00000000a001",
  reason: "revoked",
  enrollmentId: "6f1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f",
  userKeyId: "7a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d",
  occurredAt: "2027-01-15T08:00:00.000Z",
  outcome: "refused",
  count: 1,
}

describe("GatewayDeviceRefusals.Batch", () => {
  it("accepts the batch the gateway sends", () => {
    expect(GatewayDeviceRefusals.Batch.safeParse({ events: [EVENT] }).success).toBe(true)
    expect(
      GatewayDeviceRefusals.Batch.safeParse({ events: [{ ...EVENT, enrollmentId: null, userKeyId: null }] }).success,
    ).toBe(true)
  })

  it("lists exactly the reasons the gateway can report", () => {
    const reasons: string[] = [...GatewayDeviceRefusals.REASONS]
    expect(reasons.sort()).toEqual(
      [
        "malformed",
        "stale_timestamp",
        "cert_invalid",
        "cert_expired",
        "wrong_subject",
        "bad_signature",
        "htu_mismatch",
        "unknown_signer",
        "replayed",
        "revoked",
        "no_device",
        "asserted",
        "attestation_stale",
      ].sort(),
    )
  })

  it.each([
    ["an empty batch", { events: [] }],
    ["more than 100 events", { events: Array.from({ length: 101 }, () => EVENT) }],
    ["an unknown reason", { events: [{ ...EVENT, reason: "because" }] }],
    ["an unknown field", { events: [{ ...EVENT, bearer: "secret" }] }],
    ["a missing identifier field", { events: [{ ...EVENT, userKeyId: undefined }] }],
    ["a user that is not a uuid", { events: [{ ...EVENT, userId: "alice@example.com" }] }],
    ["a timestamp that is not RFC 3339", { events: [{ ...EVENT, occurredAt: "yesterday" }] }],
    ["an unknown batch member", { events: [EVENT], tenantId: EVENT.userId }],
  ])("refuses %s", (_name, value) => {
    expect(GatewayDeviceRefusals.Batch.safeParse(value).success).toBe(false)
  })
})

const SHARED = JSON.parse(
  readFileSync(path.join(import.meta.dir, "../../test/fixtures/enrollment/gateway-device-refusal-events.json"), "utf8"),
) as {
  reasons: string[]
  wouldRefuseReasons: string[]
  outcomes: string[]
  clientIssuers: string[]
  maxCount: number
  maxClientIdLength: number
  categories: Record<string, string>
  valid: Array<{ name: string; event: unknown }>
  invalid: Array<{ name: string; event: unknown }>
}

const strings = (values: readonly string[]): string[] => [...values]

describe("GatewayDeviceRefusals shared event fixture", () => {
  it("lists the same reasons, outcomes, issuers and bounds as the schema", () => {
    expect(strings(GatewayDeviceRefusals.REASONS).sort()).toEqual([...SHARED.reasons].sort())
    expect(strings(GatewayDeviceRefusals.WOULD_REFUSE_REASONS).sort()).toEqual([...SHARED.wouldRefuseReasons].sort())
    expect(strings(GatewayDeviceRefusals.OUTCOMES)).toEqual(SHARED.outcomes)
    expect(strings(GatewayDeviceRefusals.CLIENT_ISSUERS)).toEqual(SHARED.clientIssuers)
    expect(GatewayDeviceRefusals.MAX_COUNT).toBe(SHARED.maxCount)
    expect(GatewayDeviceRefusals.MAX_CLIENT_ID_LENGTH).toBe(SHARED.maxClientIdLength)
  })

  it("maps every reason onto the dashboard category the fixture names", () => {
    const categories: Record<string, string> = { ...GatewayDeviceRefusals.CATEGORY_OF }
    expect(categories).toEqual(SHARED.categories)
    for (const category of Object.values(SHARED.categories)) {
      expect(GatewayDeviceRefusals.CATEGORIES as readonly string[]).toContain(category)
    }
  })

  it.each(SHARED.valid.map((c) => [c.name, c.event]))("accepts %s", (_name, event) => {
    expect(GatewayDeviceRefusals.Batch.safeParse({ events: [event] }).success).toBe(true)
  })

  it.each(SHARED.invalid.map((c) => [c.name, c.event]))("refuses %s", (_name, event) => {
    expect(GatewayDeviceRefusals.Batch.safeParse({ events: [event] }).success).toBe(false)
  })

  it("refuses an event without an outcome or a count", () => {
    const { outcome: _outcome, ...withoutOutcome } = EVENT
    const { count: _count, ...withoutCount } = EVENT
    expect(GatewayDeviceRefusals.Event.safeParse(withoutOutcome).success).toBe(false)
    expect(GatewayDeviceRefusals.Event.safeParse(withoutCount).success).toBe(false)
    expect(GatewayDeviceRefusals.Event.parse({ ...EVENT, count: 7 }).count).toBe(7)
  })

  it("accepts a would-refuse record for every reason Enforce refuses on policy grounds", () => {
    expect(strings(GatewayDeviceRefusals.WOULD_REFUSE_REASONS).sort()).toEqual(
      ["no_device", "asserted", "attestation_stale", "unknown_signer", "htu_mismatch"].sort(),
    )
    for (const reason of GatewayDeviceRefusals.WOULD_REFUSE_REASONS) {
      const event = { ...EVENT, reason, outcome: "would_refuse" }
      expect(GatewayDeviceRefusals.Event.safeParse(event).success).toBe(true)
    }
    for (const reason of ["revoked", "replayed", "bad_signature", "cert_expired"]) {
      const event = { ...EVENT, reason, outcome: "would_refuse" }
      expect(GatewayDeviceRefusals.Event.safeParse(event).success).toBe(false)
    }
  })

  it("files an unknown signer under bad signature and a rewritten URL under stale", () => {
    expect(GatewayDeviceRefusals.CATEGORY_OF.unknown_signer).toBe("bad_signature")
    expect(GatewayDeviceRefusals.CATEGORY_OF.htu_mismatch).toBe("stale")
  })

  it("accepts a client id at the length cap and refuses one past it", () => {
    const client = (clientId: string) => ({ ...EVENT, client: { issuer: "local", clientId } })
    expect(GatewayDeviceRefusals.Event.safeParse(client("c".repeat(256))).success).toBe(true)
    expect(GatewayDeviceRefusals.Event.safeParse(client("c".repeat(257))).success).toBe(false)
    expect(GatewayDeviceRefusals.Event.safeParse(client("café")).success).toBe(false)
  })
})
