import { beforeEach, describe, expect, it, mock } from "bun:test"
import { isUuidV7 } from "@vindcom/platform-core/http/request-id"
import {
  FOREIGN_TENANT_ID,
  HOME_TENANT_ID,
  adminPrincipal,
  createAccessSimulator,
  createFakeDb,
} from "#lib/server/route-access.test-fixture.ts"

const access = createAccessSimulator()
const HOME_POLICY = "e2000000-0000-4000-8000-000000000021"
const SECOND_POLICY = "e2000000-0000-4000-8000-000000000022"
const FILTER_POLICY = "e2000000-0000-4000-8000-000000000023"
const FOREIGN_POLICY = "e9000000-0000-4000-8000-000000000029"

const DENY_ID = "019b0a52-7c00-7a3e-9d41-5b2f8c6e2a01"
const ASK_ID = "019b0a52-7c00-7a3e-9d41-5b2f8c6e2a02"
const ALLOW_ID = "019b0a52-7c00-7a3e-9d41-5b2f8c6e2a03"
const SECOND_ID = "019b0a52-7c00-7a3e-9d41-5b2f8c6e2a04"
const FOREIGN_ID = "019b0a52-7c00-7a3e-9d41-5b2f8c6e2a09"

const deny = { permission: "bash", pattern: "rm *", action: "deny" }
const ask = { permission: "bash", pattern: "git *", action: "ask" }
const allow = { permission: "read", pattern: "*", action: "allow" }
const storedRules = [
  { ...deny, ruleId: DENY_ID },
  { ...ask, ruleId: ASK_ID },
  { ...allow, ruleId: ALLOW_ID },
]

const policyRow = (id: string, tenantId: string, type: string, rules: unknown[], priority: number) => ({
  id,
  tenantId,
  name: id,
  type,
  rules,
  controls: [],
  onBlock: "inherit",
  roleIds: [],
  userIds: [],
  priority,
  enabled: true,
})

const fake = createFakeDb({
  policy: [
    policyRow(HOME_POLICY, HOME_TENANT_ID, "tool", storedRules, 10),
    policyRow(SECOND_POLICY, HOME_TENANT_ID, "custom", [{ ...deny, ruleId: SECOND_ID }], 20),
    policyRow(FILTER_POLICY, HOME_TENANT_ID, "content_filter", [{ pattern: "secret" }], 0),
    policyRow(FOREIGN_POLICY, FOREIGN_TENANT_ID, "tool", [{ ...deny, ruleId: FOREIGN_ID }], 10),
  ],
})

const audits: Record<string, unknown>[] = []

mock.module("#db", () => ({ db: fake.db, withTenantDbTransaction: fake.withTenantDbTransaction }))
import * as actualAuth from "#lib/server/auth.ts"
mock.module("#lib/server/auth.ts", () => ({
  ...actualAuth,
  requireAuth: access.requireAuth,
  requireRole: access.requireRole,
}))
mock.module("#lib/server/audit.ts", () => ({
  auditLog: async (_auth: unknown, _request: Request, status: number, options: Record<string, unknown>) => {
    audits.push({ status, ...options })
  },
}))
mock.module("#lib/server/config-publisher.ts", () => ({ ConfigPublisher: { publishConfigChanged: () => {} } }))

const collection = await import("./+server")
const single = await import("./[id]/+server")

const request = (method: string, body: unknown, path = "/api/v1/policies") =>
  new Request(`http://localhost${path}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  })

const create = (body: Record<string, unknown>) =>
  collection.POST({ request: request("POST", { name: "Rules", type: "tool", ...body }) } as never)

const update = (id: string, body: unknown) =>
  single.PATCH({ request: request("PATCH", body, `/api/v1/policies/${id}`), params: { id } } as never)

const remove = (id: string) =>
  single.DELETE({ request: request("DELETE", undefined, `/api/v1/policies/${id}`), params: { id } } as never)

type Written = { readonly rules?: { readonly ruleId?: string }[] }

const written = (op: "insert" | "update"): Written | undefined =>
  fake.writes.filter((write) => write.op === op && write.table === "policy").at(-1)?.values as Written | undefined

const writtenIds = (op: "insert" | "update") => written(op)?.rules?.map((rule) => rule.ruleId)

const auditDetails = () => audits.at(-1)?.details as { ruleIds?: { added: string[]; removed: string[] }; change: { fields: string[] } }

async function refusal(response: Response): Promise<{ status: number; code?: string }> {
  const body = (await response.json()) as { error?: { code?: string } }
  return { status: response.status, code: body.error?.code }
}

describe("rule ids on the policy routes", () => {
  beforeEach(() => {
    access.signIn(adminPrincipal())
    fake.writes.length = 0
    audits.length = 0
  })

  it("gives every rule of a new policy its own id and records the ids", async () => {
    const response = await create({ rules: [deny, ask, { ...deny }] })
    expect(response.status).toBe(201)
    const ids = writtenIds("insert") ?? []
    expect(ids).toHaveLength(3)
    expect(ids.every((id) => typeof id === "string" && isUuidV7(id))).toBe(true)
    expect(new Set(ids).size).toBe(3)
    expect(auditDetails().ruleIds).toEqual({ added: ids as string[], removed: [] })
    expect(auditDetails().change.fields).toContain("rules")
  })

  it("refuses an id the client chose for a new rule", async () => {
    expect(await refusal(await create({ rules: [{ ...deny, ruleId: "019b0a52-7c00-7a3e-9d41-5b2f8c6e2aff" }] }))).toEqual({
      status: 400,
      code: "invalid_request",
    })
    expect(await refusal(await create({ rules: [{ ...deny, ruleId: "not an id" }] }))).toMatchObject({ status: 400 })
    expect(written("insert")).toBeUndefined()
  })

  it("refuses the id of a rule in another policy of the organisation", async () => {
    expect(await refusal(await create({ rules: [{ ...deny, ruleId: SECOND_ID }] }))).toEqual({
      status: 409,
      code: "policy_rule_id_taken",
    })
    expect(await refusal(await update(HOME_POLICY, { rules: [...storedRules, { ...ask, ruleId: SECOND_ID }] }))).toEqual({
      status: 409,
      code: "policy_rule_id_taken",
    })
    expect(fake.writes.filter((write) => write.table === "policy")).toEqual([])
  })

  it("treats another organisation's rule id as unknown and says nothing about it", async () => {
    expect(await refusal(await create({ rules: [{ ...deny, ruleId: FOREIGN_ID }] }))).toEqual({
      status: 400,
      code: "invalid_request",
    })
    expect(await refusal(await update(HOME_POLICY, { rules: [{ ...deny, ruleId: FOREIGN_ID }] }))).toEqual({
      status: 400,
      code: "invalid_request",
    })
  })

  it("refuses one id on two rules", async () => {
    const response = await update(HOME_POLICY, { rules: [{ ...deny, ruleId: DENY_ID }, { ...allow, ruleId: DENY_ID }] })
    expect(await refusal(response)).toEqual({ status: 400, code: "invalid_request" })
  })

  it("keeps every rule's id when a rule is added, and gives only the new rule an id", async () => {
    const extra = { permission: "webfetch", pattern: "*", action: "deny" }
    expect((await update(HOME_POLICY, { rules: [...storedRules, extra] })).status).toBe(200)
    const ids = writtenIds("update") ?? []
    expect(ids.slice(0, 3)).toEqual([DENY_ID, ASK_ID, ALLOW_ID])
    expect(isUuidV7(ids[3] ?? "")).toBe(true)
    expect(auditDetails().ruleIds).toEqual({ added: [ids[3] ?? ""], removed: [] })
  })

  it("keeps the ids when the client reorders the rules or sends them back without ids", async () => {
    expect((await update(HOME_POLICY, { rules: [storedRules[2], storedRules[0], storedRules[1]] })).status).toBe(200)
    expect(writtenIds("update")).toEqual([ALLOW_ID, DENY_ID, ASK_ID])
    expect((await update(HOME_POLICY, { rules: [allow, deny, ask] })).status).toBe(200)
    expect(writtenIds("update")).toEqual([ALLOW_ID, DENY_ID, ASK_ID])
    expect(auditDetails().ruleIds).toBeUndefined()
  })

  it("gives an edited rule a new id and keeps the others", async () => {
    const response = await update(HOME_POLICY, {
      rules: [storedRules[0], { ...ask, action: "deny", ruleId: ASK_ID }, storedRules[2]],
    })
    expect(response.status).toBe(200)
    const ids = writtenIds("update") ?? []
    expect([ids[0], ids[2]]).toEqual([DENY_ID, ALLOW_ID])
    expect(ids[1]).not.toBe(ASK_ID)
    expect(isUuidV7(ids[1] ?? "")).toBe(true)
    expect(auditDetails().ruleIds).toEqual({ added: [ids[1] ?? ""], removed: [ASK_ID] })
  })

  it("does not touch the rules on a rename, a priority change or a switch", async () => {
    for (const body of [{ name: "Renamed" }, { priority: 30 }, { enabled: false }]) {
      fake.writes.length = 0
      expect((await update(HOME_POLICY, body)).status).toBe(200)
      expect(written("update")).not.toHaveProperty("rules")
    }
  })

  it("gives content filter rules no id", async () => {
    expect((await update(FILTER_POLICY, { rules: [{ pattern: "token" }] })).status).toBe(200)
    expect(written("update")?.rules).toEqual([{ pattern: "token" }])
    expect((await create({ type: "content_filter", rules: [{ pattern: "x" }] })).status).toBe(201)
    expect(written("insert")?.rules).toEqual([{ pattern: "x" }])
  })

  it("records the ids of the rules a deleted policy held", async () => {
    expect((await remove(HOME_POLICY)).status).toBe(204)
    expect(auditDetails().ruleIds).toEqual({ added: [], removed: [DENY_ID, ASK_ID, ALLOW_ID] })
  })
})
