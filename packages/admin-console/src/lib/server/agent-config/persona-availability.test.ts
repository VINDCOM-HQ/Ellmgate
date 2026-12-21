import { describe, expect, it } from "bun:test"
import { PersonaAvailability } from "./persona-availability"

const TENANT = "a1000000-0000-4000-8000-000000000001"
const FOREIGN_TENANT = "f9000000-0000-4000-8000-000000000009"
const ALICE = "b1000000-0000-4000-8000-000000000001"
const BOB = "b2000000-0000-4000-8000-000000000002"
const ENGINEERS = "c1000000-0000-4000-8000-000000000001"
const HR = "d1000000-0000-4000-8000-000000000001"
const HR_PARENT = "d1000000-0000-4000-8000-000000000002"

const row = (personaName: string, fields: Partial<PersonaAvailability.Row> = {}): PersonaAvailability.Row => ({
  tenantId: TENANT,
  personaName,
  apps: null,
  userIds: null,
  roleIds: null,
  departmentIds: null,
  ...fields,
})

const caller = (fields: Partial<PersonaAvailability.Caller> = {}): PersonaAvailability.Caller => ({
  tenantId: TENANT,
  userId: BOB,
  roleIds: [],
  departmentIds: [],
  ...fields,
})

describe("PersonaAvailability.allowedFor", () => {
  it("allows every persona to everyone when nothing is stored", () => {
    const allowed = PersonaAvailability.allowedFor([], caller())
    expect(allowed.allows("reviewer")).toBe(true)
    expect(allowed.apps("reviewer")).toBeUndefined()
    expect(allowed.targeted("reviewer")).toBe(false)
  })

  it("restricts only the apps when no audience is set", () => {
    const allowed = PersonaAvailability.allowedFor([row("reviewer", { apps: ["tui", "vscode"] })], caller())
    expect(allowed.allows("reviewer")).toBe(true)
    expect(allowed.apps("reviewer")).toEqual(["tui", "vscode"])
    expect(allowed.targeted("reviewer")).toBe(true)
  })

  it("keeps an empty app list as offered in no app", () => {
    expect(PersonaAvailability.allowedFor([row("reviewer", { apps: [] })], caller()).apps("reviewer")).toEqual([])
  })

  it("lets a caller in when any of the listed users, roles or departments matches", () => {
    const rows = [row("hr-helper", { userIds: [ALICE], roleIds: [ENGINEERS], departmentIds: [HR_PARENT] })]
    expect(PersonaAvailability.allowedFor(rows, caller({ userId: ALICE })).allows("hr-helper")).toBe(true)
    expect(PersonaAvailability.allowedFor(rows, caller({ roleIds: [ENGINEERS] })).allows("hr-helper")).toBe(true)
    expect(PersonaAvailability.allowedFor(rows, caller({ departmentIds: [HR, HR_PARENT] })).allows("hr-helper")).toBe(
      true,
    )
    expect(PersonaAvailability.allowedFor(rows, caller({ departmentIds: [HR] })).allows("hr-helper")).toBe(false)
    expect(PersonaAvailability.allowedFor(rows, caller()).allows("hr-helper")).toBe(false)
  })

  it("treats an empty audience list as not restricting that dimension", () => {
    const rows = [row("reviewer", { userIds: [], roleIds: [], departmentIds: [] })]
    expect(PersonaAvailability.allowedFor(rows, caller()).allows("reviewer")).toBe(true)
  })

  it("refuses a targeted persona to a caller with no user", () => {
    const rows = [row("reviewer", { userIds: [BOB] })]
    expect(PersonaAvailability.allowedFor(rows, caller({ userId: null })).allows("reviewer")).toBe(false)
  })

  it("ignores another tenant's rows (foreign-tenant negative control)", () => {
    const rows = [
      row("reviewer", { tenantId: FOREIGN_TENANT, userIds: [ALICE], apps: ["desktop"] }),
      row("hr-helper", { tenantId: FOREIGN_TENANT, userIds: [BOB] }),
    ]
    const allowed = PersonaAvailability.allowedFor(rows, caller())
    expect(allowed.allows("reviewer")).toBe(true)
    expect(allowed.apps("reviewer")).toBeUndefined()
    expect(allowed.targeted("hr-helper")).toBe(false)
  })

  it("never lets a foreign tenant's row grant a persona this tenant restricts", () => {
    const rows = [
      row("hr-helper", { userIds: [ALICE] }),
      row("hr-helper", { tenantId: FOREIGN_TENANT, userIds: [BOB] }),
    ]
    expect(PersonaAvailability.allowedFor(rows, caller()).allows("hr-helper")).toBe(false)
  })
})

describe("PersonaAvailability.audienceAllows", () => {
  it("allows everyone without an audience and matches by user, role or department", () => {
    expect(PersonaAvailability.audienceAllows(undefined, caller())).toBe(true)
    expect(PersonaAvailability.audienceAllows({ roleIds: [ENGINEERS] }, caller())).toBe(false)
    expect(PersonaAvailability.audienceAllows({ roleIds: [ENGINEERS] }, caller({ roleIds: [ENGINEERS] }))).toBe(true)
    expect(PersonaAvailability.audienceAllows({ departmentIds: [HR] }, caller({ departmentIds: [HR] }))).toBe(true)
  })
})

describe("PersonaAvailability.etagPart", () => {
  it("names the caller's user, roles and departments in a stable order", () => {
    const part = PersonaAvailability.etagPart(caller({ roleIds: [HR, ENGINEERS, HR], departmentIds: [HR_PARENT] }))
    expect(part).toBe(`audience:${BOB};roles:${ENGINEERS},${HR};departments:${HR_PARENT}`)
    expect(PersonaAvailability.etagPart(caller({ userId: null }))).toBe("audience:;roles:;departments:")
  })
})
