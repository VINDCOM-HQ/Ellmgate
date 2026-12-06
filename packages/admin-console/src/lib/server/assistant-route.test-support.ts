import { ApiError } from "#lib/server/api-utils.ts"
import * as actualChatUtils from "#lib/server/chat-utils.ts"

export const TENANT = "11110000-0000-4000-8000-000000000001"
export const CALLER = "22220000-0000-4000-8000-000000000002"
export const OWN_SESSION = "44440000-0000-4000-8000-000000000004"
export const FOREIGN_SESSION = "55550000-0000-4000-8000-000000000005"
export const TURN = "66660000-0000-4000-8000-000000000006"
export const PERSONA = "console-assistant"

export type AssistantAuthMode = "ok" | "unauthenticated" | "unlicensed"

export const assistantAccess = {
  mode: "ok" as AssistantAuthMode,
  ownershipChecks: [] as Array<{ sessionId: string; tenantId: string; userId: string }>,
}

export function resetAssistantAccess(): void {
  assistantAccess.mode = "ok"
  assistantAccess.ownershipChecks.length = 0
}

export function ownSessionRow(overrides: Record<string, unknown> = {}) {
  return {
    id: OWN_SESSION,
    tenantId: TENANT,
    userId: CALLER,
    title: "Console assistant",
    persona: PERSONA,
    modelProvider: "openai",
    modelId: "gpt-test",
    createdAt: new Date(1_000),
    updatedAt: new Date(2_000),
    ...overrides,
  }
}

export type ModuleMocker = (path: string, factory: () => Record<string, unknown>) => void

export function installAssistantAccessMocks(mockModule: ModuleMocker): void {
  mockModule("#lib/server/auth.ts", () => ({
    requireAuth: async () => {
      if (assistantAccess.mode === "unauthenticated") throw new ApiError(401, "Unauthorized")
      return { tenantId: TENANT, userId: "subject-1", email: "user@example.test", roles: [], session: { id: "auth-1" } }
    },
  }))

  mockModule("#lib/server/license-features.ts", () => ({
    requireLicenseFeature: async (_tenantId: string, feature: string) => {
      if (assistantAccess.mode === "unlicensed" && feature === "consoleAssistant") {
        throw new ApiError(403, "Feature not licensed")
      }
    },
  }))

  mockModule("#lib/server/chat-utils.ts", () => ({
    ...actualChatUtils,
    resolveUserId: async () => CALLER,
    verifySessionOwnership: async (sessionId: string, tenantId: string, userId: string) => {
      assistantAccess.ownershipChecks.push({ sessionId, tenantId, userId })
      if (sessionId !== OWN_SESSION || tenantId !== TENANT || userId !== CALLER) {
        throw new ApiError(404, "Session not found")
      }
      return ownSessionRow()
    },
  }))
}

export function jsonRequest(
  path: string,
  init: { readonly method?: string; readonly body?: unknown; readonly headers?: Record<string, string> } = {},
): Request {
  const method = init.method ?? "GET"
  const hasBody = init.body !== undefined
  return new Request(`http://localhost${path}`, {
    method,
    headers: { ...(hasBody ? { "content-type": "application/json" } : {}), ...init.headers },
    body: hasBody ? JSON.stringify(init.body) : undefined,
  })
}

export async function eventually(check: () => boolean, attempts = 200): Promise<void> {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (check()) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error("condition was not met in time")
}
