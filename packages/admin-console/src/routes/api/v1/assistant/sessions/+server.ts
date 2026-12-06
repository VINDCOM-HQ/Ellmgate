import type { RequestEvent } from "@sveltejs/kit"
import { AssistantApi } from "@vindcom/platform-core/assistant/assistant-api"
import { db } from "#db"
import { chatSessionTable } from "#schema"
import type { AuthContext } from "#lib/server/auth.ts"
import { getMergedPermissionFlags } from "#lib/server/department-auth.ts"
import { handleError, ApiError, parseBody } from "#lib/server/api-utils.ts"
import { readIdempotencyKey } from "#lib/server/operational-log-idempotency.ts"
import { acceptOnce, requestFingerprint } from "#lib/server/assistant-idempotency.ts"
import { NO_STORE, requireAssistantCaller } from "#lib/server/assistant-route.ts"
import { toAssistantSession } from "#lib/server/assistant-wire.ts"
import {
  assertConsoleAssistantReady,
  resolveConsoleAssistant,
  resolveMatchedRoleIds,
} from "#lib/server/assistant-persona.ts"
import { isConsoleAssistantModelAllowed, listConsoleAssistantModels } from "#lib/server/assistant-models.ts"

const DEFAULT_TITLE = "Console assistant"

async function createSession(
  auth: AuthContext,
  userId: string,
  body: AssistantApi.CreateSessionBody,
): Promise<AssistantApi.Session> {
  const matchedRoleIds = await resolveMatchedRoleIds(auth)
  const permissionFlags = await getMergedPermissionFlags(auth)
  const bypassUserAccessChecks = permissionFlags.manage_platform === true
  const resolution = assertConsoleAssistantReady(
    await resolveConsoleAssistant(auth, matchedRoleIds, undefined, { bypassUserAccessChecks }),
  )

  if (body.model) {
    const catalog = await listConsoleAssistantModels(auth.tenantId, resolution.personaName, matchedRoleIds, {
      bypassUserAccessChecks,
    })
    if (!isConsoleAssistantModelAllowed(catalog.models, body.model.providerId, body.model.modelId)) {
      throw new ApiError(400, "Selected model is not available for the console assistant", "model_not_available")
    }
  }
  const model = body.model ?? { providerId: resolution.providerId, modelId: resolution.modelId }

  const [row] = await db()
    .insert(chatSessionTable)
    .values({
      tenantId: auth.tenantId,
      userId,
      authSessionId: auth.session?.id,
      title: body.title ?? DEFAULT_TITLE,
      persona: resolution.personaName,
      modelProvider: model.providerId,
      modelId: model.modelId,
    })
    .returning()
  if (!row) throw new Error("Assistant session was not stored")
  return toAssistantSession(row)
}

export const POST = async ({ request }: RequestEvent) => {
  try {
    const { auth, userId } = await requireAssistantCaller(request)
    const idempotencyKey = readIdempotencyKey(request)
    const body = await parseBody(request, AssistantApi.CreateSessionBody)
    const fingerprint = await requestFingerprint(["session", JSON.stringify(body)])
    const created = await acceptOnce(
      { tenantId: auth.tenantId, userId },
      idempotencyKey,
      fingerprint,
      AssistantApi.Session,
      () => createSession(auth, userId, body),
    )
    return Response.json(
      { data: created.result },
      {
        status: created.replayed ? 200 : 201,
        headers: { ...NO_STORE, Location: AssistantApi.sessionPath(created.result.id) },
      },
    )
  } catch (e) {
    return handleError(e)
  }
}
