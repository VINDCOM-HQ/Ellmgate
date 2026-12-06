import { z } from "zod"
import { AssistantApi } from "@vindcom/platform-core/assistant/assistant-api"
import type { chatSessionTable } from "#schema"
import { requireAuth, type AuthContext } from "#lib/server/auth.ts"
import { ApiError, parseInput } from "#lib/server/api-utils.ts"
import { resolveUserId, verifySessionOwnership } from "#lib/server/chat-utils.ts"
import { getConsoleAssistantPersonaName } from "#lib/server/assistant-persona.ts"
import { requireLicenseFeature } from "#lib/server/license-features.ts"

export type AssistantCaller = { readonly auth: AuthContext; readonly userId: string }

export type AssistantSessionCaller = AssistantCaller & {
  readonly session: typeof chatSessionTable.$inferSelect
}

const SessionParams = z.object({ sessionId: AssistantApi.Id })

export const NO_STORE = { "Cache-Control": "no-store" } as const

export async function requireAssistantCaller(request: Request): Promise<AssistantCaller> {
  const auth = await requireAuth(request)
  await requireLicenseFeature(auth.tenantId, "consoleAssistant")
  return { auth, userId: await resolveUserId(auth) }
}

export async function requireAssistantSession(
  request: Request,
  params: Partial<Record<string, string>>,
): Promise<AssistantSessionCaller> {
  const auth = await requireAuth(request)
  await requireLicenseFeature(auth.tenantId, "consoleAssistant")
  const { sessionId } = parseInput(SessionParams, { sessionId: params.sessionId })
  const userId = await resolveUserId(auth)
  const session = await verifySessionOwnership(sessionId, auth.tenantId, userId)
  const personaName = await getConsoleAssistantPersonaName(auth.tenantId)
  if (!personaName || session.persona !== personaName) {
    throw new ApiError(404, "Session not found", "not_found")
  }
  return { auth, userId, session }
}

export function requestIpOf(request: Request): string {
  return request.headers.get("x-forwarded-for") ?? "unknown"
}
