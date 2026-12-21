import { beforeEach, describe, expect, it, mock } from "bun:test"
import {
  FOREIGN_TENANT_ID,
  HOME_TENANT_ID,
  adminPrincipal,
  createAccessSimulator,
  createFakeDb,
  principal,
} from "#lib/server/route-access.test-fixture.ts"
import { ApiError } from "@vindcom/platform-core/http/api-error"

const access = createAccessSimulator()
const BUILD = "e1000000-0000-4000-8000-000000000021"
const CODER = "e1000000-0000-4000-8000-000000000022"
const FOREIGN_BUILD = "e9000000-0000-4000-8000-000000000029"

const persona = (id: string, tenantId: string, name: string) => ({
  id,
  tenantId,
  name,
  mode: "primary",
  prompt: "Help.",
  hidden: false,
  modelStrategy: "inherit",
  model: null,
  routingRules: [],
  permission: {},
  enabled: true,
})

const fake = createFakeDb({
  agent_persona: [
    persona(BUILD, HOME_TENANT_ID, "build"),
    persona(CODER, HOME_TENANT_ID, "coder"),
    persona(FOREIGN_BUILD, FOREIGN_TENANT_ID, "build"),
  ],
})

const guardCalls: unknown[] = []
const guardRefusals = new Set<string>()

mock.module("#db", () => ({ db: fake.db, withTenantDbTransaction: fake.withTenantDbTransaction }))
import * as actualAuth from "#lib/server/auth.ts"
mock.module("#lib/server/auth.ts", () => ({
  ...actualAuth,
  requireAuth: access.requireAuth,
  requireRole: access.requireRole,
}))
const auditDetails: Array<Record<string, unknown> | undefined> = []
mock.module("#lib/server/audit.ts", () => ({
  auditLog: async (
    _auth: unknown,
    _request: Request,
    _status: number,
    options?: { details?: Record<string, unknown> },
  ) => {
    auditDetails.push(options?.details)
  },
}))
mock.module("#lib/server/config-publisher.ts", () => ({ ConfigPublisher: { publishConfigChanged: () => {} } }))
mock.module("#lib/server/assistant-persona.ts", () => ({ clearConsoleAssistantPersonaIfMatches: async () => {} }))
mock.module("#lib/server/persona-default-guard.ts", () => ({
  PersonaDefaultGuard: {
    assertAllowed: async (tenantId: string, change: { readonly id: string }) => {
      guardCalls.push({ tenantId, change })
      if (guardRefusals.has(change.id)) throw new ApiError(409, "coder is the default agent for the organisation.")
    },
  },
}))

const single = await import("./[id]/+server")

const call = (method: "PATCH" | "DELETE", id: string, body?: unknown) => {
  const request = new Request(`http://localhost/api/v1/personas/${id}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const event = { request, params: { id } } as never
  return method === "PATCH" ? single.PATCH(event) : single.DELETE(event)
}

const personaWrites = () => fake.writes.filter((write) => write.table === "agent_persona")

const message = async (response: Response) => ((await response.json()) as { error: { message: string } }).error.message

describe("built-in personas on the persona routes", () => {
  beforeEach(() => {
    access.signIn(adminPrincipal())
    fake.writes.length = 0
    guardCalls.length = 0
    guardRefusals.clear()
    auditDetails.length = 0
  })

  it("refuses to delete a built-in persona and points at the Built-in agents switch", async () => {
    const response = await call("DELETE", BUILD)
    expect(response.status).toBe(409)
    expect(await message(response)).toContain("Switch them off under Built-in agents")
    expect(personaWrites()).toEqual([])
  })

  it("refuses to rename a built-in persona but allows other edits", async () => {
    const renamed = await call("PATCH", BUILD, { name: "builder" })
    expect(renamed.status).toBe(409)
    expect(personaWrites()).toEqual([])
    expect((await call("PATCH", BUILD, { description: "Main agent." })).status).toBe(200)
  })

  it("refuses renaming a persona to the name of a built-in agent that has no row", async () => {
    const renamed = await call("PATCH", CODER, { name: "security-review" })
    expect(renamed.status).toBe(409)
    expect(await message(renamed)).toContain("built-in agent")
    expect(personaWrites()).toEqual([])
  })

  it("asks the default guard before deleting or editing a persona and returns its refusal", async () => {
    guardRefusals.add(CODER)
    const deleted = await call("DELETE", CODER)
    expect(deleted.status).toBe(409)
    expect(await message(deleted)).toContain("default agent")
    expect((await call("PATCH", CODER, { enabled: false })).status).toBe(409)
    expect(personaWrites()).toEqual([])
    expect(guardCalls).toEqual([
      { tenantId: HOME_TENANT_ID, change: { kind: "delete", id: CODER } },
      { tenantId: HOME_TENANT_ID, change: { kind: "update", id: CODER, fields: { enabled: false } } },
    ])
  })

  it("records which persona fields an edit changed and masks the prompt", async () => {
    expect((await call("PATCH", CODER, { description: "Writes code.", prompt: "Write tidy code." })).status).toBe(200)
    expect(auditDetails).toEqual([{ change: { v: 1, fields: ["prompt", "description"], masked: ["prompt"] } }])
  })

  it("deletes a custom persona the guard allows", async () => {
    expect((await call("DELETE", CODER)).status).toBe(204)
    expect(personaWrites().map((write) => write.op)).toEqual(["delete"])
  })

  it("returns 401 unauthenticated, 403 without the admin role and 404 for another tenant's persona", async () => {
    access.signOut()
    expect((await call("DELETE", CODER)).status).toBe(401)
    access.signIn(principal())
    expect((await call("DELETE", CODER)).status).toBe(403)
    access.signIn(adminPrincipal())
    expect((await call("DELETE", FOREIGN_BUILD)).status).toBe(404)
    expect(personaWrites()).toEqual([])
  })
})
