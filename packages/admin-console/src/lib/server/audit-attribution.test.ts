import { beforeEach, describe, expect, mock, test } from "bun:test"

const TENANT = "a0000000-0000-1000-8000-000000000001"
const OWNER_UUID = "d0000000-0000-1000-8000-000000000004"
const OTHER_UUID = "d0000000-0000-1000-8000-000000000005"
const OWNER_SUBJECT = "local:owner@example.com"
const SYSTEM_ACTOR = "00000000-0000-0000-0000-000000000000"

type Space = "console" | "entra" | "idp" | undefined
type Lookup = { tenantId: string; subject: string; space: Space }

const lookups: Lookup[] = []
let directory: ReadonlyMap<string, string> = new Map()
let lookupFailure: Error | null = null

function directoryKey(subject: string, space: Space): string {
  return `${space ?? "unknown"}:${subject}`
}

mock.module("./agent-caller", () => ({
  findAgentCallerUser: async (tenantId: string, subject: string, space: Space) => {
    lookups.push({ tenantId, subject, space })
    if (lookupFailure) throw lookupFailure
    const id = tenantId === TENANT ? directory.get(directoryKey(subject, space)) : undefined
    return id ? { id, email: "owner@example.com", displayName: "Owner", suspendedAt: null } : undefined
  },
}))
mock.module("./server-logger", () => ({
  logger: { info: () => {}, error: () => {}, warn: () => {}, debug: () => {} },
}))

const { AuditAttribution } = await import("./audit-attribution")

describe("AuditAttribution.of", () => {
  beforeEach(() => {
    lookups.length = 0
    lookupFailure = null
    directory = new Map([
      [directoryKey(OWNER_SUBJECT, "idp"), OWNER_UUID],
      [directoryKey(OWNER_UUID, "console"), OWNER_UUID],
    ])
  })

  test("names the owner's user id for the owner's session subject and keeps the subject", async () => {
    expect(await AuditAttribution.of(TENANT, OWNER_SUBJECT, "idp")).toEqual({
      actorId: OWNER_UUID,
      subject: OWNER_SUBJECT,
    })
    expect(lookups).toEqual([{ tenantId: TENANT, subject: OWNER_SUBJECT, space: "idp" }])
  })

  test("names the user id without a subject when the caller already presents the user id", async () => {
    expect(await AuditAttribution.of(TENANT, OWNER_UUID, "console")).toEqual({ actorId: OWNER_UUID })
    expect(lookups).toEqual([{ tenantId: TENANT, subject: OWNER_UUID, space: "console" }])
  })

  test("never attributes an IdP subject that equals another user's console id to that user", async () => {
    const attribution = await AuditAttribution.of(TENANT, OWNER_UUID, "idp")
    expect(attribution).toEqual({ actorId: SYSTEM_ACTOR, subject: OWNER_UUID })
    expect(lookups).toEqual([{ tenantId: TENANT, subject: OWNER_UUID, space: "idp" }])
  })

  test("never attributes an Entra subject that equals another user's console id to that user", async () => {
    expect(await AuditAttribution.of(TENANT, OWNER_UUID, "entra")).toEqual({
      actorId: SYSTEM_ACTOR,
      subject: OWNER_UUID,
    })
  })

  test("never uses the tenant id when the subject has no user row", async () => {
    const attribution = await AuditAttribution.of(TENANT, "local:nobody@example.com", "idp")
    expect(attribution).toEqual({ actorId: SYSTEM_ACTOR, subject: "local:nobody@example.com" })
    expect(attribution.actorId).not.toBe(TENANT)
  })

  test("keeps an unknown console uuid subject as the actor, as before", async () => {
    expect(await AuditAttribution.of(TENANT, OTHER_UUID, "console")).toEqual({ actorId: OTHER_UUID })
  })

  test("keeps a uuid subject of unknown space as the actor without looking it up", async () => {
    const service = "c0000000-0000-1000-8000-000000000003"
    expect(await AuditAttribution.of(TENANT, service, undefined)).toEqual({ actorId: service })
    expect(lookups).toEqual([])
  })

  test("records the system actor and the subject, without a lookup, for a non-uuid subject of unknown space", async () => {
    expect(await AuditAttribution.of(TENANT, OWNER_SUBJECT, undefined)).toEqual({
      actorId: SYSTEM_ACTOR,
      subject: OWNER_SUBJECT,
    })
    expect(lookups).toEqual([])
  })

  test("records the system actor with no lookup when there is no principal", async () => {
    expect(await AuditAttribution.of(TENANT, undefined, "idp")).toEqual({ actorId: SYSTEM_ACTOR })
    expect(await AuditAttribution.of(TENANT, "", "idp")).toEqual({ actorId: SYSTEM_ACTOR })
    expect(lookups).toEqual([])
  })

  test("falls back without failing the write when the user lookup fails", async () => {
    lookupFailure = new Error("database unavailable")
    expect(await AuditAttribution.of(TENANT, OWNER_SUBJECT, "idp")).toEqual({
      actorId: SYSTEM_ACTOR,
      subject: OWNER_SUBJECT,
    })
  })

  test("looks the subject up only inside the given tenant (foreign-tenant negative control)", async () => {
    const foreign = "b0000000-0000-1000-8000-000000000002"
    expect(await AuditAttribution.of(foreign, OWNER_SUBJECT, "idp")).toEqual({
      actorId: SYSTEM_ACTOR,
      subject: OWNER_SUBJECT,
    })
    expect(lookups).toEqual([{ tenantId: foreign, subject: OWNER_SUBJECT, space: "idp" }])
  })
})
