import { beforeEach, describe, expect, it, mock } from "bun:test"
import { AssistantApi } from "@vindcom/platform-core/assistant/assistant-api"
import { requiresCsrfCheck } from "#lib/server/request-path.ts"
import {
  CALLER,
  FOREIGN_SESSION,
  OWN_SESSION,
  PERSONA,
  TENANT,
  assistantAccess,
  installAssistantAccessMocks,
  jsonRequest,
  resetAssistantAccess,
} from "#lib/server/assistant-route.test-support.ts"

const persona = { name: PERSONA as string | null }

installAssistantAccessMocks(mock.module)

mock.module("#lib/server/assistant-persona.ts", () => ({
  getConsoleAssistantPersonaName: async () => persona.name,
}))

const routeModule = await import("./+server")
const { GET } = routeModule

function sessionPath(sessionId: string): string {
  return `/api/v1/assistant/sessions/${sessionId}`
}

function read(sessionId: string) {
  return GET({ request: jsonRequest(sessionPath(sessionId)), params: { sessionId } } as never)
}

beforeEach(() => {
  resetAssistantAccess()
  persona.name = PERSONA
})

describe("GET /api/v1/assistant/sessions/[sessionId]", () => {
  it("exports only GET and is a read outside the CSRF check", () => {
    expect(Object.keys(routeModule).sort()).toEqual(["GET"])
    expect(requiresCsrfCheck(sessionPath(OWN_SESSION), "GET")).toBe(false)
  })

  it("refuses unauthenticated callers with 401", async () => {
    assistantAccess.mode = "unauthenticated"
    expect((await read(OWN_SESSION)).status).toBe(401)
    expect(assistantAccess.ownershipChecks).toEqual([])
  })

  it("refuses tenants without the console assistant licence with 403", async () => {
    assistantAccess.mode = "unlicensed"
    expect((await read(OWN_SESSION)).status).toBe(403)
    expect(assistantAccess.ownershipChecks).toEqual([])
  })

  it("rejects a session id that is not a UUID with 400", async () => {
    expect((await read("../sessions")).status).toBe(400)
    expect(assistantAccess.ownershipChecks).toEqual([])
  })

  it("answers 404 for another user's session after an owner-scoped lookup", async () => {
    expect((await read(FOREIGN_SESSION)).status).toBe(404)
    expect(assistantAccess.ownershipChecks).toEqual([{ sessionId: FOREIGN_SESSION, tenantId: TENANT, userId: CALLER }])
  })

  it("answers 404 for an own session that belongs to a different persona", async () => {
    persona.name = "another-persona"
    expect((await read(OWN_SESSION)).status).toBe(404)
    persona.name = null
    expect((await read(OWN_SESSION)).status).toBe(404)
  })

  it("returns the session in the camelCase wire shape with no-store caching", async () => {
    const response = await read(OWN_SESSION)
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    const body = (await response.json()) as { data: unknown }
    expect(AssistantApi.Session.parse(body.data)).toEqual({
      id: OWN_SESSION,
      title: "Console assistant",
      providerId: "openai",
      modelId: "gpt-test",
      createdAt: "1970-01-01T00:00:01.000Z",
      updatedAt: "1970-01-01T00:00:02.000Z",
    })
  })
})
