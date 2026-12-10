import type { RequestEvent } from "@sveltejs/kit"
import { AssistantApi } from "@vindcom/platform-core/assistant/assistant-api"
import { and, asc, desc, eq, inArray, isNull } from "drizzle-orm"
import { db } from "#db"
import { chatMessagePartTable, chatMessageTable, chatSessionTable } from "#schema"
import type { AuthContext } from "#lib/server/auth.ts"
import { getMergedPermissionFlags } from "#lib/server/department-auth.ts"
import { handleError, ApiError, parseBody } from "#lib/server/api-utils.ts"
import { readIdempotencyKey } from "#lib/server/operational-log-idempotency.ts"
import { acceptOnce, requestFingerprint } from "#lib/server/assistant-idempotency.ts"
import { NO_STORE, requireAssistantCaller } from "#lib/server/assistant-route.ts"
import { toAssistantSession } from "#lib/server/assistant-wire.ts"
import {
  assertConsoleAssistantReady,
  getConsoleAssistantPersonaName,
  resolveConsoleAssistant,
  resolveMatchedRoleIds,
} from "#lib/server/assistant-persona.ts"
import { isConsoleAssistantModelAllowed, listConsoleAssistantModels } from "#lib/server/assistant-models.ts"
import { describeChat, isAutomaticTitle } from "#lib/server/assistant-session-title.ts"

const DEFAULT_TITLE = "Console assistant"
const SESSION_LIST_LIMIT = 30

type ChatOpening = { user?: string; assistant?: string }

function listedTitle(stored: string, opening: ChatOpening | undefined): string {
  const description = describeChat(opening?.user, opening?.assistant)
  if (!description || !isAutomaticTitle(stored, opening?.user, opening?.assistant)) return stored
  return description
}

async function openings(tenantId: string, sessionIds: readonly string[]): Promise<Map<string, ChatOpening>> {
  if (sessionIds.length === 0) return new Map()
  const rows = await db()
    .select({
      sessionId: chatMessageTable.sessionId,
      role: chatMessageTable.role,
      content: chatMessagePartTable.content,
    })
    .from(chatMessageTable)
    .innerJoin(chatMessagePartTable, eq(chatMessagePartTable.messageId, chatMessageTable.id))
    .where(
      and(
        eq(chatMessageTable.tenantId, tenantId),
        eq(chatMessagePartTable.type, "text"),
        inArray(chatMessageTable.sessionId, [...sessionIds]),
      ),
    )
    .orderBy(asc(chatMessageTable.sortKey))
  const lines = new Map<string, ChatOpening>()
  for (const row of rows) {
    const opening = lines.get(row.sessionId) ?? {}
    const text = (row.content ?? "").replace(/\s+/g, " ").trim()
    if (!text) continue
    if (row.role === "user" && !opening.user) opening.user = text
    if (row.role === "assistant" && !opening.assistant) opening.assistant = text
    lines.set(row.sessionId, opening)
  }
  return lines
}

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

async function listSessions(auth: AuthContext, userId: string): Promise<AssistantApi.Session[]> {
  const personaName = await getConsoleAssistantPersonaName(auth.tenantId)
  if (!personaName) return []
  const rows = await db()
    .select()
    .from(chatSessionTable)
    .where(
      and(
        eq(chatSessionTable.tenantId, auth.tenantId),
        eq(chatSessionTable.userId, userId),
        eq(chatSessionTable.persona, personaName),
        isNull(chatSessionTable.archivedAt),
      ),
    )
    .orderBy(desc(chatSessionTable.updatedAt))
    .limit(SESSION_LIST_LIMIT)
  const lines = await openings(
    auth.tenantId,
    rows.map((row) => row.id),
  )
  return rows.map((row) => {
    const session = toAssistantSession(row)
    return { ...session, title: listedTitle(session.title, lines.get(row.id)) }
  })
}

export const GET = async ({ request }: RequestEvent) => {
  try {
    const { auth, userId } = await requireAssistantCaller(request)
    return Response.json({ data: await listSessions(auth, userId) }, { headers: NO_STORE })
  } catch (e) {
    return handleError(e)
  }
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
