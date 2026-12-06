import { describe, expect, test } from "bun:test"
import { auditActorView } from "./audit-actor-view"

const TENANT = "a0000000-0000-1000-8000-000000000001"
const USER = "d0000000-0000-1000-8000-000000000004"
const SYSTEM_ACTOR = "00000000-0000-0000-0000-000000000000"

describe("auditActorView", () => {
  test("shows the email and the user id for a row attributed to a user", () => {
    expect(auditActorView({ actorId: USER, actorEmail: "owner@example.com" }, TENANT)).toEqual({
      id: USER,
      label: "owner@example.com",
    })
  })

  test("shows an old owner row, recorded under the tenant id, by its email and hides the tenant id", () => {
    const view = auditActorView({ actorId: TENANT, actorEmail: "owner@example.com" }, TENANT)
    expect(view).toEqual({ id: null, label: "owner@example.com" })
    expect(JSON.stringify(view)).not.toContain(TENANT)
  })

  test("shows an old row with no email under the tenant id as the system, never the tenant id", () => {
    const view = auditActorView({ actorId: TENANT, actorEmail: null }, TENANT)
    expect(view).toEqual({ id: null, label: "System" })
    expect(JSON.stringify(view)).not.toContain(TENANT)
  })

  test("shows the system actor as the system unless a service name was recorded", () => {
    expect(auditActorView({ actorId: SYSTEM_ACTOR, actorEmail: null }, TENANT)).toEqual({ id: null, label: "System" })
    expect(auditActorView({ actorId: SYSTEM_ACTOR, actorEmail: "key-monitor" }, TENANT)).toEqual({
      id: null,
      label: "key-monitor",
    })
  })

  test("shortens the id of a user row that has no email", () => {
    expect(auditActorView({ actorId: USER, actorEmail: null }, TENANT)).toEqual({ id: USER, label: "d0000000..." })
  })

  test("treats an empty email as missing", () => {
    expect(auditActorView({ actorId: TENANT, actorEmail: "" }, TENANT)).toEqual({ id: null, label: "System" })
  })
})
