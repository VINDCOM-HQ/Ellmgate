import { describe, expect, it } from "bun:test"
import { deviceAuditGroupId, enrollmentActivationId, type ActivationTokenLookup } from "./device-audit-group"

const TENANT = "a1000000-0000-4000-8000-000000000001"
const ACTIVATION = "c1000000-0000-4000-8000-0000000000a1"
const KEY_ACTIVATION = "c1000000-0000-4000-8000-0000000000a2"
const TOKEN = "d1000000-0000-4000-8000-0000000000e1"

function lookupOf(tokens: Readonly<Record<string, { tokenId: string; tokenClass: string }>>) {
  const calls: Array<[string, string]> = []
  const lookup: ActivationTokenLookup = async (tenantId, activationId) => {
    calls.push([tenantId, activationId])
    return tokens[activationId] ?? null
  }
  return { lookup, calls }
}

describe("enrollmentActivationId", () => {
  it("takes the device activation first, then the user key's activation", () => {
    expect(
      enrollmentActivationId({ activation: { id: ACTIVATION }, userKey: { key: { activationId: KEY_ACTIVATION } } }),
    ).toBe(ACTIVATION)
    expect(enrollmentActivationId({ activation: null, userKey: { key: { activationId: KEY_ACTIVATION } } })).toBe(
      KEY_ACTIVATION,
    )
    expect(enrollmentActivationId({ activation: null, userKey: null })).toBeNull()
    expect(enrollmentActivationId(undefined)).toBeNull()
  })
})

describe("deviceAuditGroupId", () => {
  it("is the enrolment token the device proved, looked up inside the caller's tenant", async () => {
    const { lookup, calls } = lookupOf({ [KEY_ACTIVATION]: { tokenId: TOKEN, tokenClass: "bulk" } })
    const enrollment = { activation: null, userKey: { key: { activationId: KEY_ACTIVATION } } }
    expect(await deviceAuditGroupId(TENANT, enrollment, lookup)).toBe(TOKEN)
    expect(calls).toEqual([[TENANT, KEY_ACTIVATION]])
  })

  it("has no group without an enrolment proof, for an unknown activation or a bot replica token", async () => {
    const { lookup, calls } = lookupOf({ [ACTIVATION]: { tokenId: TOKEN, tokenClass: "bot_replica" } })
    expect(await deviceAuditGroupId(TENANT, { activation: null, userKey: null }, lookup)).toBeNull()
    expect(calls).toEqual([])
    expect(await deviceAuditGroupId(TENANT, { activation: { id: ACTIVATION }, userKey: null }, lookup)).toBeNull()
    expect(await deviceAuditGroupId(TENANT, { activation: { id: KEY_ACTIVATION }, userKey: null }, lookup)).toBeNull()
  })
})
