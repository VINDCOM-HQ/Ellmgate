import { describe, expect, it } from "bun:test"
import { GatewayDeviceRefusals } from "@vindcom/platform-core/schemas/gateway-device-refusals"
import { gatewayRefusalDetails, withinIngestBounds } from "./gateway-device-refusals"

const EVENT = GatewayDeviceRefusals.Event.parse({
  userId: "a1b2c3d4-0000-4000-8000-00000000a001",
  reason: "revoked",
  enrollmentId: "6f1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f",
  userKeyId: "7a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d",
  occurredAt: "2027-01-15T08:00:00.000Z",
  outcome: "refused",
  count: 1,
})

describe("gatewayRefusalDetails", () => {
  it("stores a single refused request with its category", () => {
    expect(gatewayRefusalDetails(EVENT)).toEqual({
      source: "gateway",
      reason: "revoked",
      category: "revoked",
      outcome: "refused",
      enrollmentId: EVENT.enrollmentId,
      userKeyId: EVENT.userKeyId,
      occurredAt: EVENT.occurredAt,
      count: 1,
    })
  })

  it("stores the client, the count and the last occurrence of an aggregated would-refuse record", () => {
    const event = GatewayDeviceRefusals.Event.parse({
      ...EVENT,
      reason: "asserted",
      outcome: "would_refuse",
      client: { issuer: "local", clientId: "ellmgate-desktop" },
      count: 12,
      lastOccurredAt: "2027-01-15T08:05:00.000Z",
    })
    expect(gatewayRefusalDetails(event)).toMatchObject({
      reason: "asserted",
      category: "not_attested",
      outcome: "would_refuse",
      count: 12,
      lastOccurredAt: "2027-01-15T08:05:00.000Z",
      clientIssuer: "local",
      clientId: "ellmgate-desktop",
    })
  })

  it("keeps only allowlisted keys", () => {
    const keys = Object.keys(
      gatewayRefusalDetails({
        ...EVENT,
        client: { issuer: "enterprise", clientId: "x" },
        count: 3,
        lastOccurredAt: EVENT.occurredAt,
      }),
    ).sort()
    expect(keys).toEqual(
      [
        "category",
        "clientId",
        "clientIssuer",
        "count",
        "enrollmentId",
        "lastOccurredAt",
        "occurredAt",
        "outcome",
        "reason",
        "source",
        "userKeyId",
      ].sort(),
    )
  })
})

describe("withinIngestBounds", () => {
  const now = new Date("2027-01-15T12:00:00.000Z")
  const at = (offsetMs: number) => new Date(now.getTime() + offsetMs).toISOString()
  const DAY = 86_400_000

  it("accepts an occurrence up to a day either side of now", () => {
    expect(withinIngestBounds({ ...EVENT, occurredAt: at(-DAY) }, now)).toBe(true)
    expect(withinIngestBounds({ ...EVENT, occurredAt: at(DAY) }, now)).toBe(true)
    expect(withinIngestBounds({ ...EVENT, occurredAt: at(-60_000), lastOccurredAt: at(0) }, now)).toBe(true)
  })

  it.each([
    ["a first occurrence more than a day old", { occurredAt: at(-DAY - 1) }],
    ["a first occurrence more than a day ahead", { occurredAt: at(DAY + 1) }],
    ["a last occurrence more than a day ahead", { occurredAt: at(0), lastOccurredAt: at(DAY + 1) }],
    ["a last occurrence far in the past", { occurredAt: at(-DAY - 5), lastOccurredAt: at(-DAY - 1) }],
  ])("refuses %s", (_name, overrides) => {
    expect(withinIngestBounds({ ...EVENT, ...overrides }, now)).toBe(false)
  })
})
