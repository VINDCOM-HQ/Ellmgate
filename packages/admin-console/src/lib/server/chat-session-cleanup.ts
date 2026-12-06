import { and, eq } from "drizzle-orm"
import { db } from "#db"
import { chatSessionTable } from "#schema"

export async function wipeChatForAuthSession(authSessionId: string): Promise<void> {
  if (!authSessionId) return
  try {
    await db().delete(chatSessionTable).where(eq(chatSessionTable.authSessionId, authSessionId))
  } catch {
    return
  }
}

export async function wipeChatForUser(tenantId: string, userId: string): Promise<void> {
  try {
    await db()
      .delete(chatSessionTable)
      .where(and(eq(chatSessionTable.tenantId, tenantId), eq(chatSessionTable.userId, userId)))
  } catch {
    return
  }
}
