import { beforeEach, describe, expect, it, mock } from "bun:test"
import { AgentHarness } from "@vindcom/platform-core/schemas/agent-harness"
import {
  FOREIGN_TENANT_ID,
  HOME_TENANT_ID,
  createFakeDb,
} from "#lib/server/route-access.test-fixture.ts"

const PERSONA = "b1000000-0000-4000-8000-000000000001"
const BUILD = "b1000000-0000-4000-8000-000000000002"
const KEPT_SEED = "b1000000-0000-4000-8000-000000000003"
const HOME_ROLE = "c1000000-0000-4000-8000-000000000001"
const FOREIGN_ROLE = "c9000000-0000-4000-8000-000000000009"

const LINT = "npm run lint"
const HARNESS = {
  version: 1,
  workingRules: "Run the checks.",
  checkScripts: [{ name: "lint", interpreter: "sh", digest: AgentHarness.contentDigest(LINT), content: LINT }],
}

const row = (id: string, name: string, fields: Record<string, unknown> = {}) => ({
  id,
  tenantId: HOME_TENANT_ID,
  name,
  description: "Reviews code",
  specialty: null,
  mode: "subagent",
  prompt: "Review carefully",
  color: null,
  hidden: false,
  modelStrategy: "inherit",
  model: null,
  routingRules: [],
  permission: {},
  harness: null,
  formerBuiltIn: false,
  enabled: true,
  ...fields,
})

const tables: Record<string, Record<string, unknown>[]> = {}
const fake = createFakeDb(tables)
const published: string[] = []

mock.module("#db", () => ({ db: fake.db, withTenantDbTransaction: fake.withTenantDbTransaction }))
mock.module("#lib/server/config-publisher.ts", () => ({
  ConfigPublisher: { publishConfigChanged: async (_tenantId: string, source: string) => published.push(source) },
}))
mock.module("#lib/server/persona-default-guard.ts", () => ({
  PersonaDefaultGuard: { assertAllowed: async () => undefined },
}))
mock.module("#lib/server/assistant-persona.ts", () => ({
  clearConsoleAssistantPersonaIfMatches: async () => undefined,
}))

const { personaRestoreTargets } = await import("./personas")
const target = personaRestoreTargets[0]
if (!target) throw new Error("no persona target")

const ACTOR = { tenantId: HOME_TENANT_ID, userId: "u", email: "admin@example.com", roles: [], session: null }

function apply(resourceKey: string, values: Record<string, unknown>) {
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

beforeEach(() => {
  tables.agent_persona = [
    row(PERSONA, "reviewer"),
    row(BUILD, "build", { mode: "primary" }),
    row(KEPT_SEED, "code-review", { formerBuiltIn: true }),
  ]
  tables.persona_availability = [
    { tenantId: HOME_TENANT_ID, personaName: "reviewer", apps: ["tui"], userIds: null, roleIds: null, departmentIds: null },
    { tenantId: FOREIGN_TENANT_ID, personaName: "reviewer", apps: ["desktop"], userIds: null, roleIds: null, departmentIds: null },
  ]
  tables.role = [
    { id: HOME_ROLE, tenantId: HOME_TENANT_ID },
    { id: FOREIGN_ROLE, tenantId: FOREIGN_TENANT_ID },
  ]
  tables.user = []
  tables.department = []
  fake.writes.length = 0
  published.length = 0
})

describe("persona restore target", () => {
  it("restores the persona's settings, harness and availability and publishes the change", async () => {
    const applied = await apply(PERSONA, {
      enabled: false,
      description: null,
      harness: { version: 1, workingRules: "Be brief." },
      availability: { apps: ["desktop"], roleIds: [HOME_ROLE] },
    })
    expect(writes("agent_persona")[0]?.values).toEqual({
      enabled: false,
      description: null,
      harness: { version: 1, workingRules: "Be brief." },
    })
    expect(writes("persona_availability").map((write) => write.op)).toEqual(["delete", "insert"])
    expect(writes("persona_availability")[1]?.values).toMatchObject({ personaName: "reviewer", apps: ["desktop"], roleIds: [HOME_ROLE] })
    expect(applied.before).toMatchObject({ availability: { apps: ["tui"] } })
    expect(fake.tenantScopes).toContain(HOME_TENANT_ID)
    await target.publish(HOME_TENANT_ID)
    expect(published).toEqual(["personas"])
  })

  it("reads the current persona with its availability, so drift checks compare like with like", async () => {
    expect(await target.current(HOME_TENANT_ID, PERSONA)).toMatchObject({ name: "reviewer", availability: { apps: ["tui"] } })
  })

  it("clears a harness and an availability recorded as null", async () => {
    await apply(PERSONA, { harness: null, availability: null })
    expect(writes("agent_persona")[0]?.values).toEqual({ harness: null })
    expect(writes("persona_availability").map((write) => write.op)).toEqual(["delete"])
  })

  it("moves the availability with a restored rename and keeps a renamed former built-in as custom", async () => {
    await apply(KEPT_SEED, { name: "code-review-team" })
    expect(writes("agent_persona")[0]?.values).toEqual({ name: "code-review-team", formerBuiltIn: false })
    expect(writes("persona_availability").map((write) => write.op)).toEqual(["delete", "update"])
  })

  it("refuses a harness on a built-in, a reserved name and a foreign role", async () => {
    expect(await refusal(apply(BUILD, { harness: { version: 1 } }))).toEqual({ status: 409, code: "restore_invalid" })
    expect(await refusal(apply(KEPT_SEED, { harness: { version: 1 } }))).toEqual({ status: 409, code: "restore_invalid" })
    expect(await refusal(apply(PERSONA, { name: "spec" }))).toEqual({ status: 409, code: "restore_invalid" })
    expect(await refusal(apply(PERSONA, { availability: { roleIds: [FOREIGN_ROLE] } }))).toEqual({
      status: 409,
      code: "restore_invalid",
    })
    expect(fake.writes).toEqual([])
  })

  it("refuses values the current schema rejects", async () => {
    expect(await refusal(apply(PERSONA, { name: "Not Valid!" }))).toEqual({ status: 409, code: "restore_invalid" })
    expect(await refusal(apply(PERSONA, { modelStrategy: "fixed" }))).toEqual({ status: 409, code: "restore_invalid" })
    expect(await refusal(apply(PERSONA, { harness: { ...HARNESS, checkScripts: [{ ...HARNESS.checkScripts[0], content: "x" }] } }))).toEqual({
      status: 409,
      code: "restore_invalid",
    })
    expect(await refusal(apply(PERSONA, { availability: { apps: ["browser"] } }))).toEqual({ status: 409, code: "restore_invalid" })
    expect(fake.writes).toEqual([])
  })

  it("answers for a persona in another tenant as no longer existing", async () => {
    tables.agent_persona = [{ ...row(PERSONA, "reviewer"), tenantId: FOREIGN_TENANT_ID }]
    expect(await refusal(apply(PERSONA, { enabled: false }))).toEqual({ status: 409, code: "restore_invalid" })
  })
})
