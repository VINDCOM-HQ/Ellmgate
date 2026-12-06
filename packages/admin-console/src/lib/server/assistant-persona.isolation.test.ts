import { errorResponse as houseErrorResponse } from "@vindcom/platform-core/http/error-body"
import { describe, expect, it, mock, beforeEach } from "bun:test"

const TENANT = "a0000000-0000-1000-8000-000000000001"

let consoleAssistantName: string | null = "ellmgate-ai"
let hideCalls: Array<{ tenantId: string; name: string; hidden: boolean }> = []

class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message)
  }
}

mock.module("#lib/server/api-utils.ts", () => ({
  apiErrorResponse: houseErrorResponse,
  ApiError,
  parseBody: async () => ({}),
  handleError: (error: unknown) => {
    throw error
  },
}))

mock.module("#schema", () => ({
  tenantTable: { id: "id", consoleAssistantPersonaName: "consoleAssistantPersonaName" },
  agentPersonaTable: { tenantId: "tenantId", name: "name", hidden: "hidden" },
  llmConfigTable: {},
}))

mock.module("#db", () => ({
  db: () => ({
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => [{ consoleAssistantPersonaName: consoleAssistantName }],
        }),
      }),
    }),
    update: () => ({
      set: (body: { hidden: boolean }) => ({
        where: async () => {
          hideCalls.push({ tenantId: TENANT, name: "ellmgate-ai", hidden: body.hidden })
          return []
        },
      }),
    }),
  }),
}))

mock.module("#lib/server/auth.ts", () => ({}))
mock.module("#lib/server/chat-enterprise.ts", () => ({
  enforcePersonaPermission: async () => undefined,
  resolvePersonaModel: async () => null,
}))

const { getConsoleAssistantExcludeNames, assertPersonaNotConsoleAssistant, hideConsoleAssistantPersona } = await import(
  "./assistant-persona"
)

describe("console assistant downstream isolation helpers", () => {
  beforeEach(() => {
    consoleAssistantName = "ellmgate-ai"
    hideCalls = []
  })

  it("returns exclude set with assigned console assistant name", async () => {
    const names = await getConsoleAssistantExcludeNames(TENANT)
    expect([...names]).toEqual(["ellmgate-ai"])
  })

  it("returns empty exclude set when console assistant is not configured", async () => {
    consoleAssistantName = null
    const names = await getConsoleAssistantExcludeNames(TENANT)
    expect(names.size).toBe(0)
  })

  it("404s when resolving the console assistant persona for gateway", async () => {
    await expect(assertPersonaNotConsoleAssistant(TENANT, "ellmgate-ai")).rejects.toMatchObject({
      status: 404,
    })
  })

  it("allows resolving other personas for gateway", async () => {
    await expect(assertPersonaNotConsoleAssistant(TENANT, "general")).resolves.toBeUndefined()
  })

  it("marks the assigned persona as hidden", async () => {
    await hideConsoleAssistantPersona(TENANT, "ellmgate-ai")
    expect(hideCalls).toEqual([{ tenantId: TENANT, name: "ellmgate-ai", hidden: true }])
  })
})
