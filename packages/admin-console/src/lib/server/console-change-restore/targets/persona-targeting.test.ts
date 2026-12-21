import { beforeEach, describe, expect, it, mock } from "bun:test"
import { FOREIGN_TENANT_ID, HOME_TENANT_ID, createFakeDb } from "#lib/server/route-access.test-fixture.ts"

const HOME_ROLE = "c1000000-0000-4000-8000-000000000001"
const FOREIGN_ROLE = "c9000000-0000-4000-8000-000000000009"
const HOME_USER = "b1000000-0000-4000-8000-000000000011"
const FOREIGN_USER = "b9000000-0000-4000-8000-000000000019"

const tables: Record<string, Record<string, unknown>[]> = {}
const fake = createFakeDb(tables)
const published: string[] = []

mock.module("#db", () => ({ db: fake.db, withTenantDbTransaction: fake.withTenantDbTransaction }))
mock.module("#lib/server/config-publisher.ts", () => ({
  ConfigPublisher: { publishConfigChanged: async (_tenantId: string, source: string) => published.push(source) },
}))

const { personaTargetingRestoreTargets } = await import("./persona-targeting")
const { restoreTarget } = await import("../../console-change-restore-targets")

function targetFor(resource: string) {
  const found = personaTargetingRestoreTargets.find((target) => target.resource === resource)
  if (!found) throw new Error(`no ${resource} target`)
  return found
}

const availability = targetFor("persona-availability")
const improvement = targetFor("improvement-policy")

const ACTOR = { tenantId: HOME_TENANT_ID, userId: "u", email: "admin@example.com", roles: [], session: null }

function applyTo(target: typeof availability, resourceKey: string, values: Record<string, unknown>) {
  return target.apply({
    actor: ACTOR,
    request: new Request("http://localhost/api/v1/console-changes/x/restorations", { method: "POST" }),
    resourceKey,
    values,
    current: {},
  })
}

async function refusal(promise: Promise<unknown>): Promise<{ status: number; code: string | undefined }> {
  try {
    await promise
    return { status: 0, code: undefined }
  } catch (error) {
    const failure = error as { status?: number; code?: string }
    return { status: failure.status ?? -1, code: failure.code }
  }
}

const writes = (table: string) => fake.writes.filter((write) => write.table === table)

const EVERYWHERE = { apps: null, userIds: null, roleIds: null, departmentIds: null }

beforeEach(() => {
  tables.persona_availability = [
    { tenantId: HOME_TENANT_ID, personaName: "spec", apps: ["tui"], userIds: null, roleIds: null, departmentIds: null },
    { tenantId: FOREIGN_TENANT_ID, personaName: "spec", apps: ["desktop"], userIds: null, roleIds: null, departmentIds: null },
  ]
  tables.agent_persona = [
    { id: "e1000000-0000-4000-8000-000000000031", tenantId: HOME_TENANT_ID, name: "hr-helper" },
    { id: "e1000000-0000-4000-8000-000000000032", tenantId: HOME_TENANT_ID, name: "code-review" },
    { id: "e9000000-0000-4000-8000-000000000039", tenantId: FOREIGN_TENANT_ID, name: "foreign-helper" },
  ]
  tables.tenant = [
    { id: HOME_TENANT_ID, improvementPolicy: { policy: { agents: ["build"], lessons: false } } },
    { id: FOREIGN_TENANT_ID, improvementPolicy: { policy: { agents: "all", lessons: true } } },
  ]
  tables.role = [
    { id: HOME_ROLE, tenantId: HOME_TENANT_ID },
    { id: FOREIGN_ROLE, tenantId: FOREIGN_TENANT_ID },
  ]
  tables.user = [
    { id: HOME_USER, tenantId: HOME_TENANT_ID },
    { id: FOREIGN_USER, tenantId: FOREIGN_TENANT_ID },
  ]
  tables.department = []
  fake.writes.length = 0
  published.length = 0
})

describe("persona targeting restore targets", () => {
  it("are registered for the change history and need manage_ai", () => {
    expect(restoreTarget("persona-availability")?.resource).toBe("persona-availability")
    expect(restoreTarget("improvement-policy")?.resource).toBe("improvement-policy")
    expect(availability.fields).toEqual(["apps", "userIds", "roleIds", "departmentIds"])
    expect(improvement.fields).toEqual(["policy", "audience"])
    expect(availability.secretFields).toEqual([])
    expect(improvement.secretFields).toEqual([])
  })
})

describe("built-in availability restore target", () => {
  it("reads the current availability in the recorded shape, every field present", async () => {
    expect(await availability.current(HOME_TENANT_ID, "spec")).toEqual({ ...EVERYWHERE, apps: ["tui"] })
    expect(await availability.current(HOME_TENANT_ID, "plan")).toEqual(EVERYWHERE)
  })

  it("restores the recorded availability in the caller's tenant and publishes the personas config", async () => {
    const applied = await applyTo(availability, "spec", { ...EVERYWHERE, apps: ["desktop"], roleIds: [HOME_ROLE] })
    expect(writes("persona_availability").map((write) => write.op)).toEqual(["delete", "insert"])
    expect(writes("persona_availability")[1]?.values).toEqual({
      tenantId: HOME_TENANT_ID,
      personaName: "spec",
      apps: ["desktop"],
      userIds: null,
      roleIds: [HOME_ROLE],
      departmentIds: null,
    })
    expect(fake.tenantScopes).toContain(HOME_TENANT_ID)
    expect(applied.before).toEqual({ ...EVERYWHERE, apps: ["tui"] })
    expect(applied.after).toEqual({ ...EVERYWHERE, apps: ["desktop"], roleIds: [HOME_ROLE] })
    await availability.publish(HOME_TENANT_ID)
    expect(published).toEqual(["personas"])
  })

  it("restores 'available everywhere' by removing the row", async () => {
    const applied = await applyTo(availability, "spec", EVERYWHERE)
    expect(writes("persona_availability").map((write) => write.op)).toEqual(["delete"])
    expect(applied.after).toEqual(EVERYWHERE)
  })

  it("refuses a name that is not an engine built-in, or one a kept copy uses, and writes nothing", async () => {
    expect(await refusal(applyTo(availability, "hr-helper", EVERYWHERE))).toEqual({ status: 409, code: "restore_invalid" })
    expect(await refusal(applyTo(availability, "Not Valid!", EVERYWHERE))).toEqual({ status: 409, code: "restore_invalid" })
    expect(await refusal(applyTo(availability, "code-review", EVERYWHERE))).toEqual({ status: 409, code: "restore_invalid" })
    expect(fake.writes).toEqual([])
  })

  it("refuses a recorded role or user of another tenant (foreign-tenant negative control)", async () => {
    expect(await refusal(applyTo(availability, "spec", { ...EVERYWHERE, roleIds: [FOREIGN_ROLE] }))).toEqual({
      status: 409,
      code: "restore_invalid",
    })
    expect(await refusal(applyTo(availability, "spec", { ...EVERYWHERE, userIds: [FOREIGN_USER] }))).toEqual({
      status: 409,
      code: "restore_invalid",
    })
    expect(fake.writes).toEqual([])
  })

  it("refuses values the current schema rejects", async () => {
    expect(await refusal(applyTo(availability, "spec", { ...EVERYWHERE, apps: ["browser"] }))).toEqual({
      status: 409,
      code: "restore_invalid",
    })
    expect(await refusal(applyTo(availability, "spec", { ...EVERYWHERE, roleIds: ["not-a-uuid"] }))).toEqual({
      status: 409,
      code: "restore_invalid",
    })
    expect(fake.writes).toEqual([])
  })
})

describe("improvement targeting restore target", () => {
  it("reads the current targeting of the caller's tenant only, in the recorded shape", async () => {
    expect(await improvement.current(HOME_TENANT_ID, HOME_TENANT_ID)).toEqual({
      policy: { agents: ["build"], lessons: false },
      audience: null,
    })
    expect(await improvement.current(HOME_TENANT_ID, FOREIGN_TENANT_ID)).toBeNull()
  })

  it("restores the recorded policy and audience and publishes the tenant config", async () => {
    const applied = await applyTo(improvement, HOME_TENANT_ID, {
      policy: { agents: ["build", "hr-helper"], lessons: true },
      audience: { roleIds: [HOME_ROLE] },
    })
    const tenantWrites = writes("tenant")
    expect(tenantWrites).toHaveLength(1)
    expect(tenantWrites[0]?.values).toEqual({
      improvementPolicy: { policy: { agents: ["build", "hr-helper"], lessons: true }, audience: { roleIds: [HOME_ROLE] } },
    })
    expect(applied.before).toEqual({ policy: { agents: ["build"], lessons: false }, audience: null })
    expect(applied.after).toEqual({
      policy: { agents: ["build", "hr-helper"], lessons: true },
      audience: { roleIds: [HOME_ROLE] },
    })
    await improvement.publish(HOME_TENANT_ID)
    expect(published).toEqual(["tenant"])
  })

  it("restores the loop switched off everywhere", async () => {
    const applied = await applyTo(improvement, HOME_TENANT_ID, { policy: null, audience: null })
    expect(writes("tenant")[0]?.values).toEqual({ improvementPolicy: null })
    expect(applied.after).toEqual({ policy: null, audience: null })
  })

  it("refuses another tenant's record, a foreign audience and an agent that no longer exists", async () => {
    expect(
      await refusal(applyTo(improvement, FOREIGN_TENANT_ID, { policy: { agents: "all", lessons: true }, audience: null })),
    ).toEqual({ status: 409, code: "restore_invalid" })
    expect(
      await refusal(
        applyTo(improvement, HOME_TENANT_ID, { policy: { agents: "all", lessons: true }, audience: { userIds: [FOREIGN_USER] } }),
      ),
    ).toEqual({ status: 409, code: "restore_invalid" })
    expect(
      await refusal(applyTo(improvement, HOME_TENANT_ID, { policy: { agents: ["foreign-helper"], lessons: true }, audience: null })),
    ).toEqual({ status: 409, code: "restore_invalid" })
    expect(
      await refusal(applyTo(improvement, HOME_TENANT_ID, { policy: { agents: "all", lessons: "yes" }, audience: null })),
    ).toEqual({ status: 409, code: "restore_invalid" })
    expect(fake.writes).toEqual([])
  })
})
