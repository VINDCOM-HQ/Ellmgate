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
  ownSessionRow,
  resetAssistantAccess,
} from "#lib/server/assistant-route.test-support.ts"

const persona = { name: PERSONA as string | null }

installAssistantAccessMocks(mock.module)

mock.module("#lib/server/assistant-persona.ts", () => ({
  getConsoleAssistantPersonaName: async () => persona.name,
}))

const removal = { deleted: 0, active: false }

mock.module("#db", () => ({
  db: () => ({
    delete: () => ({
      where: async () => {
        removal.deleted += 1
      },
    }),
    update: () => ({
      set: (values: { title: string }) => ({
        where: () => ({
          returning: async () => [
            {
              ...ownSessionRow(),
              title: values.title,
            },
          ],
        }),
      }),
    }),
  }),
}))

mock.module("#lib/server/assistant-turns.ts", () => ({
  isAssistantTurnActive: async () => removal.active,
}))

const routeModule = await import("./+server")
const { DELETE, GET, PATCH } = routeModule

function sessionPath(sessionId: string): string {
  return `/api/v1/assistant/sessions/${sessionId}`
}

function read(sessionId: string) {
  return GET({ request: jsonRequest(sessionPath(sessionId)), params: { sessionId } } as never)
}

beforeEach(() => {
  resetAssistantAccess()
  persona.name = PERSONA
  removal.deleted = 0
  removal.active = false
})

function remove(sessionId: string) {
  return DELETE({ request: jsonRequest(sessionPath(sessionId), { method: "DELETE" }), params: { sessionId } } as never)
}

describe("GET /api/v1/assistant/sessions/[sessionId]", () => {
  it("exports GET, PATCH and DELETE, and guards writes with CSRF", () => {
    expect(Object.keys(routeModule).sort()).toEqual(["DELETE", "GET", "PATCH"])
    expect(requiresCsrfCheck(sessionPath(OWN_SESSION), "GET")).toBe(false)
    expect(requiresCsrfCheck(sessionPath(OWN_SESSION), "PATCH")).toBe(true)
    expect(requiresCsrfCheck(sessionPath(OWN_SESSION), "DELETE")).toBe(true)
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
    expect(removal.deleted).toBe(0)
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

describe("PATCH /api/v1/assistant/sessions/[sessionId]", () => {
  function rename(sessionId: string, title: unknown) {
    return PATCH({
      request: jsonRequest(sessionPath(sessionId), { method: "PATCH", body: { title } }),
      params: { sessionId },
    } as never)
  }

  it("renames the caller's session", async () => {
    const response = await rename(OWN_SESSION, "  Fleet usage  ")
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    const body = (await response.json()) as { data: { title: string } }
    expect(body.data.title).toBe("Fleet usage")
  })

  it("rejects an empty title", async () => {
    expect((await rename(OWN_SESSION, "   ")).status).toBe(400)
  })

  it("answers 404 for another user's session", async () => {
    expect((await rename(FOREIGN_SESSION, "Fleet usage")).status).toBe(404)
  })
})

describe("DELETE /api/v1/assistant/sessions/[sessionId]", () => {
  it("refuses unauthenticated callers with 401 and deletes nothing", async () => {
    assistantAccess.mode = "unauthenticated"
    expect((await remove(OWN_SESSION)).status).toBe(401)
    expect(removal.deleted).toBe(0)
  })

  it("answers 404 for another user's session and deletes nothing", async () => {
    expect((await remove(FOREIGN_SESSION)).status).toBe(404)
    expect(removal.deleted).toBe(0)
  })

  it("answers 409 while a turn is running and deletes nothing", async () => {
    removal.active = true
    const response = await remove(OWN_SESSION)
    expect(response.status).toBe(409)
    expect(removal.deleted).toBe(0)
  })

  it("deletes the caller's session", async () => {
    const response = await remove(OWN_SESSION)
    expect(response.status).toBe(204)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(removal.deleted).toBe(1)
  })
})
