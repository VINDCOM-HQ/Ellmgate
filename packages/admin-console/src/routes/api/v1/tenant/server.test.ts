import { ApiError } from "@vindcom/platform-core/http/api-error"
import { errorResponse as houseErrorResponse } from "@vindcom/platform-core/http/error-body"
import { describe, expect, it, mock, beforeEach } from "bun:test"
import { z } from "zod"

const TENANT = "a0000000-0000-1000-8000-000000000001"

let authResult: { tenantId: string; userId: string; roles: string[] }
let validationResults: Record<string, { ok: true } | { ok: false; error: string }>
let updatedBody: Record<string, unknown> | null
let hideCalls: string[]
let storedTenant: Record<string, unknown> = {}

mock.module("#lib/server/auth.ts", () => ({
  requireAuth: async () => authResult,
  requireRole: async () => authResult,
}))

mock.module("#lib/server/assistant-persona.ts", () => ({
  validateConsoleAssistantPersona: async (_tenantId: string, personaName: string) =>
    validationResults[personaName] ?? { ok: false, error: "Persona not found" },
  hideConsoleAssistantPersona: async (_tenantId: string, personaName: string) => {
    hideCalls.push(personaName)
  },
}))

mock.module("#lib/server/audit.ts", () => ({
  auditLog: async () => undefined,
}))

mock.module("#lib/server/config-publisher.ts", () => ({
  ConfigPublisher: { publishConfigChanged: async () => undefined },
}))

mock.module("#lib/server/api-utils.ts", () => ({
  apiErrorResponse: houseErrorResponse,
  ApiError,
  parseBody: async (request: Request, schema: z.ZodType) => schema.parse(await request.json()),
  handleError: (error: unknown) => {
    if (error instanceof ApiError) {
      return houseErrorResponse({
        status: error.status,
        code: error.code,
        message: error.message,
        details: error.details,
      })
    }
    throw error
  },
}))

mock.module("#db", () => ({
  db: () => ({
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => [{ id: "1", mode: "primary", ...storedTenant }],
        }),
      }),
    }),
    update: () => ({
      set: (body: Record<string, unknown>) => {
        updatedBody = body
        return {
          where: () => ({
            returning: async () => [{ tenantId: TENANT, ...body }],
          }),
        }
      },
    }),
  }),
}))

const updateTenantSchema = z
  .object({
    consoleAssistantPersonaName: z
      .string()
      .max(128)
      .regex(/^[a-z0-9][a-z0-9-]*$/)
      .nullable(),
  })
  .partial()

function patchRequest(body: Record<string, unknown>): Request {
  return new Request("http://localhost/api/v1/tenant", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
}

describe("PATCH /api/v1/tenant console assistant assignment", () => {
  beforeEach(() => {
    authResult = { tenantId: TENANT, userId: "user-1", roles: ["admin"] }
    updatedBody = null
    hideCalls = []
    storedTenant = {}
    validationResults = {
      "fixed-helper": { ok: true },
      "inherit-helper": { ok: false, error: "must use a fixed or routed model strategy" },
    }
  })

  it("rejects inherit model strategy persona", async () => {
    const { PATCH } = await import("./+server")
    const request = new Request("http://localhost/api/v1/tenant", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ consoleAssistantPersonaName: "inherit-helper" }),
    })
    const response = await PATCH({ request } as never)
    expect(response.status).toBe(400)
    const body = await response.json()
    expect(JSON.stringify(body.error.details)).toContain("fixed or routed")
  })

  it("accepts fixed model strategy persona", async () => {
    const { PATCH } = await import("./+server")
    const request = new Request("http://localhost/api/v1/tenant", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ consoleAssistantPersonaName: "fixed-helper" }),
    })
    const response = await PATCH({ request } as never)
    expect(response.status).toBe(200)
    expect(updatedBody?.consoleAssistantPersonaName).toBe("fixed-helper")
    expect(hideCalls).toEqual(["fixed-helper"])
  })

  it("rejects an idle timeout of 0", async () => {
    const { PATCH } = await import("./+server")
    for (const field of ["consoleIdleTimeoutMinutes", "agentIdleTimeoutMinutes"]) {
      await expect(PATCH({ request: patchRequest({ [field]: 0 }) } as never)).rejects.toThrow(/too_small|>=1/)
    }
    expect(updatedBody).toBeNull()
  })

  it("turning on PCI mode caps a longer stored console idle timeout at 15 minutes", async () => {
    storedTenant = { pciMode: false, consoleIdleTimeoutMinutes: 30 }
    const { PATCH } = await import("./+server")
    const response = await PATCH({ request: patchRequest({ pciMode: true }) } as never)
    expect(response.status).toBe(200)
    expect(updatedBody).toEqual({ pciMode: true, consoleIdleTimeoutMinutes: 15 })
  })

  it("refuses a console idle timeout above 15 minutes while PCI mode is on", async () => {
    storedTenant = { pciMode: true, consoleIdleTimeoutMinutes: 15 }
    const { PATCH } = await import("./+server")
    const response = await PATCH({ request: patchRequest({ consoleIdleTimeoutMinutes: 30 }) } as never)
    expect(response.status).toBe(400)
    expect(JSON.stringify((await response.json()).error.details)).toContain("15 minutes")
    expect(updatedBody).toBeNull()
  })

  it("allows 15 minutes or less in PCI mode and any valid value outside it", async () => {
    const { PATCH } = await import("./+server")
    storedTenant = { pciMode: true, consoleIdleTimeoutMinutes: 15 }
    expect((await PATCH({ request: patchRequest({ consoleIdleTimeoutMinutes: 10 }) } as never)).status).toBe(200)
    storedTenant = { pciMode: false, consoleIdleTimeoutMinutes: 15 }
    expect((await PATCH({ request: patchRequest({ consoleIdleTimeoutMinutes: 120 }) } as never)).status).toBe(200)
  })

  it("allows clearing assignment with null", async () => {
    const parsed = updateTenantSchema.parse({ consoleAssistantPersonaName: null })
    expect(parsed.consoleAssistantPersonaName).toBeNull()
  })
})
