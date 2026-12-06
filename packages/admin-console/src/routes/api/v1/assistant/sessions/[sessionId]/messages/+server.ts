import type { RequestEvent } from "@sveltejs/kit"
import { z } from "zod"
import { and, asc, desc, eq, inArray, lt, or } from "drizzle-orm"
import { AssistantApi } from "@vindcom/platform-core/assistant/assistant-api"
import { Page } from "@vindcom/platform-core/http/page"
import { db } from "#db"
import { chatMessagePartTable, chatMessageTable } from "#schema"
import { handleError, parseInput } from "#lib/server/api-utils.ts"
import { decodePageCursor, keysetPage, pageResponse } from "#lib/server/paginate.ts"
import { requireAssistantSession } from "#lib/server/assistant-route.ts"
import { toAssistantMessage } from "#lib/server/assistant-wire.ts"

const PAGE_KIND = "assistant-messages"

const MessagesQuery = z.strictObject(Page.queryShape(AssistantApi.MESSAGES_PAGE))

type MessageRow = typeof chatMessageTable.$inferSelect

function olderThanCursor(sessionId: string, cursor: string | undefined) {
  const inSession = eq(chatMessageTable.sessionId, sessionId)
  if (cursor === undefined) return inSession
  const [sortKey, id] = decodePageCursor(cursor, `${PAGE_KIND}:${sessionId}`)
  const position = String(sortKey)
  return and(
    inSession,
    or(
      lt(chatMessageTable.sortKey, position),
      and(eq(chatMessageTable.sortKey, position), lt(chatMessageTable.id, id)),
    ),
  )
}

async function partsOf(rows: readonly MessageRow[]) {
  if (rows.length === 0) return []
  return db()
    .select({
      messageId: chatMessagePartTable.messageId,
      type: chatMessagePartTable.type,
      content: chatMessagePartTable.content,
    })
    .from(chatMessagePartTable)
    .where(
      inArray(
        chatMessagePartTable.messageId,
        rows.map((row) => row.id),
      ),
    )
    .orderBy(asc(chatMessagePartTable.sortKey))
}

export const GET = async ({ params, request }: RequestEvent) => {
  try {
    const { session } = await requireAssistantSession(request, params)
    const query = parseInput(MessagesQuery, Object.fromEntries(new URL(request.url).searchParams))
    const rows = await db()
      .select()
      .from(chatMessageTable)
      .where(olderThanCursor(session.id, query.cursor))
      .orderBy(desc(chatMessageTable.sortKey), desc(chatMessageTable.id))
      .limit(query.limit + 1)
    const page = keysetPage(rows, query.limit, {
      kind: `${PAGE_KIND}:${session.id}`,
      key: (row) => [row.sortKey, row.id],
    })
    const chronological = [...page.data].reverse()
    const parts = await partsOf(chronological)
    const data = chronological.map((row) =>
      toAssistantMessage(
        row,
        parts.filter((part) => part.messageId === row.id),
      ),
    )
    return pageResponse({ data, nextCursor: page.nextCursor })
  } catch (e) {
    return handleError(e)
  }
}
