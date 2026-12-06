import { and, eq, isNull, lte, gte, or, desc, sql } from "drizzle-orm"
import { db } from "#db"
import { userMemoryTable, userBehaviourProfileTable, memoryConfigTable } from "#schema"
import { UserMemory } from "@vindcom/platform-core/schemas/user-memory"
import { ApiError } from "@vindcom/platform-core/http/api-error"

export const PERSONALISATION_DISABLED_MESSAGE = "Personal memory is turned off for this organisation."

export class PersonalisationDisabledError extends ApiError {
  constructor() {
    super(403, PERSONALISATION_DISABLED_MESSAGE)
    this.name = "PersonalisationDisabledError"
  }
}

export namespace MemoryService {
  const MAX_RENDER_ENTRIES = 20

  export async function getConfig(tenantId: string) {
    const rows = await db().select().from(memoryConfigTable).where(eq(memoryConfigTable.tenantId, tenantId)).limit(1)
    const row = rows[0]
    return {
      personalisationEnabled: row?.personalisationEnabled ?? false,
      maxMemoriesPerUser: row?.maxMemoriesPerUser ?? 100,
      memoryRetentionDays: row?.memoryRetentionDays ?? null,
      autoExtractMemories: row?.autoExtractMemories ?? true,
    }
  }

  export async function ingestMemory(tenantId: string, userId: string, entry: UserMemory.Create): Promise<string> {
    const config = await getConfig(tenantId)
    if (!config.personalisationEnabled) throw new PersonalisationDisabledError()

    let expiresAt: Date | null = null
    if (entry.expiresAt) {
      expiresAt = new Date(entry.expiresAt)
    } else if (config.memoryRetentionDays) {
      expiresAt = new Date(Date.now() + config.memoryRetentionDays * 24 * 60 * 60 * 1000)
    }

    const [inserted] = await db()
      .insert(userMemoryTable)
      .values({
        tenantId,
        userId,
        content: entry.content,
        category: entry.category,
        source: entry.source,
        confidence: entry.confidence,
        expiresAt,
      })
      .returning({ id: userMemoryTable.id })

    await pruneExcessMemories(tenantId, userId, config.maxMemoriesPerUser)

    return inserted.id
  }

  export async function retrieveMemories(
    tenantId: string,
    userId: string,
    limit = MAX_RENDER_ENTRIES,
  ): Promise<UserMemory.ScoredEntry[]> {
    const now = new Date()
    const rows = await db()
      .select()
      .from(userMemoryTable)
      .where(
        and(
          eq(userMemoryTable.tenantId, tenantId),
          eq(userMemoryTable.userId, userId),
          or(isNull(userMemoryTable.expiresAt), gte(userMemoryTable.expiresAt, now)),
        ),
      )
      .orderBy(desc(userMemoryTable.updatedAt))

    const scored = rows.map((row) => ({
      id: row.id,
      tenantId: row.tenantId,
      userId: row.userId,
      content: row.content,
      category: row.category as UserMemory.Category,
      source: row.source as UserMemory.Source,
      confidence: row.confidence,
      accessCount: row.accessCount,
      lastAccessedAt: row.lastAccessedAt?.toISOString() ?? null,
      expiresAt: row.expiresAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      score: UserMemory.scoreEntry({
        confidence: row.confidence,
        accessCount: row.accessCount,
        lastAccessedAt: row.lastAccessedAt,
        createdAt: row.createdAt,
      }),
    }))

    scored.sort((a, b) => b.score - a.score)

    const returned = scored.slice(0, limit)
    for (const entry of returned) {
      await db()
        .update(userMemoryTable)
        .set({
          accessCount: sql`${userMemoryTable.accessCount} + 1`,
          lastAccessedAt: now,
        })
        .where(eq(userMemoryTable.id, entry.id))
    }

    return returned
  }

  function toEntry(row: typeof userMemoryTable.$inferSelect): UserMemory.Entry {
    return {
      id: row.id,
      tenantId: row.tenantId,
      userId: row.userId,
      content: row.content,
      category: row.category as UserMemory.Category,
      source: row.source as UserMemory.Source,
      confidence: row.confidence,
      accessCount: row.accessCount,
      lastAccessedAt: row.lastAccessedAt?.toISOString() ?? null,
      expiresAt: row.expiresAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    }
  }

  export async function listMemories(tenantId: string, userId: string): Promise<UserMemory.Entry[]> {
    const rows = await db()
      .select()
      .from(userMemoryTable)
      .where(and(eq(userMemoryTable.tenantId, tenantId), eq(userMemoryTable.userId, userId)))
      .orderBy(desc(userMemoryTable.createdAt))

    return rows.map(toEntry)
  }

  export async function getMemory(
    tenantId: string,
    userId: string,
    memoryId: string,
  ): Promise<UserMemory.Entry | null> {
    const [row] = await db()
      .select()
      .from(userMemoryTable)
      .where(
        and(
          eq(userMemoryTable.id, memoryId),
          eq(userMemoryTable.tenantId, tenantId),
          eq(userMemoryTable.userId, userId),
        ),
      )
      .limit(1)
    return row ? toEntry(row) : null
  }

  export async function deleteMemory(tenantId: string, userId: string, memoryId: string): Promise<void> {
    await db()
      .delete(userMemoryTable)
      .where(
        and(
          eq(userMemoryTable.id, memoryId),
          eq(userMemoryTable.tenantId, tenantId),
          eq(userMemoryTable.userId, userId),
        ),
      )
  }

  export async function clearMemories(tenantId: string, userId: string): Promise<void> {
    await db()
      .delete(userMemoryTable)
      .where(and(eq(userMemoryTable.tenantId, tenantId), eq(userMemoryTable.userId, userId)))
  }

  export async function pruneExpiredMemories(tenantId: string): Promise<number> {
    const now = new Date()
    const result = await db()
      .delete(userMemoryTable)
      .where(and(eq(userMemoryTable.tenantId, tenantId), lte(userMemoryTable.expiresAt, now)))
      .returning({ id: userMemoryTable.id })
    return result.length
  }

  export async function getProfile(tenantId: string, userId: string): Promise<UserMemory.BehaviourProfile | null> {
    const rows = await db()
      .select()
      .from(userBehaviourProfileTable)
      .where(and(eq(userBehaviourProfileTable.tenantId, tenantId), eq(userBehaviourProfileTable.userId, userId)))
      .limit(1)

    const row = rows[0]
    if (!row) return null

    return {
      id: row.id,
      tenantId: row.tenantId,
      userId: row.userId,
      expertiseLevel: (row.expertiseLevel as UserMemory.ExpertiseLevel) ?? null,
      preferredResponseStyle: (row.preferredResponseStyle as UserMemory.ResponseStyle) ?? null,
      domainKeywords: (row.domainKeywords as string[]) ?? [],
      totalSessions: row.totalSessions,
      lastSessionAt: row.lastSessionAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    }
  }

  export async function upsertProfile(
    tenantId: string,
    userId: string,
    updates: UserMemory.ProfileUpdate,
  ): Promise<UserMemory.BehaviourProfile> {
    const existing = await db()
      .select()
      .from(userBehaviourProfileTable)
      .where(and(eq(userBehaviourProfileTable.tenantId, tenantId), eq(userBehaviourProfileTable.userId, userId)))
      .limit(1)

    if (existing.length === 0) {
      const [inserted] = await db()
        .insert(userBehaviourProfileTable)
        .values({
          tenantId,
          userId,
          expertiseLevel: updates.expertiseLevel ?? null,
          preferredResponseStyle: updates.preferredResponseStyle ?? null,
          domainKeywords: updates.domainKeywords ?? [],
        })
        .returning()
      return {
        id: inserted.id,
        tenantId: inserted.tenantId,
        userId: inserted.userId,
        expertiseLevel: (inserted.expertiseLevel as UserMemory.ExpertiseLevel) ?? null,
        preferredResponseStyle: (inserted.preferredResponseStyle as UserMemory.ResponseStyle) ?? null,
        domainKeywords: (inserted.domainKeywords as string[]) ?? [],
        totalSessions: inserted.totalSessions,
        lastSessionAt: inserted.lastSessionAt?.toISOString() ?? null,
        createdAt: inserted.createdAt.toISOString(),
        updatedAt: inserted.updatedAt.toISOString(),
      }
    }

    const row = existing[0]
    const [updated] = await db()
      .update(userBehaviourProfileTable)
      .set({
        ...(updates.expertiseLevel !== undefined && { expertiseLevel: updates.expertiseLevel }),
        ...(updates.preferredResponseStyle !== undefined && {
          preferredResponseStyle: updates.preferredResponseStyle,
        }),
        ...(updates.domainKeywords !== undefined && { domainKeywords: updates.domainKeywords }),
      })
      .where(eq(userBehaviourProfileTable.id, row.id))
      .returning()

    return {
      id: updated.id,
      tenantId: updated.tenantId,
      userId: updated.userId,
      expertiseLevel: (updated.expertiseLevel as UserMemory.ExpertiseLevel) ?? null,
      preferredResponseStyle: (updated.preferredResponseStyle as UserMemory.ResponseStyle) ?? null,
      domainKeywords: (updated.domainKeywords as string[]) ?? [],
      totalSessions: updated.totalSessions,
      lastSessionAt: updated.lastSessionAt?.toISOString() ?? null,
      createdAt: updated.createdAt.toISOString(),
      updatedAt: updated.updatedAt.toISOString(),
    }
  }

  async function pruneExcessMemories(tenantId: string, userId: string, maxCount: number): Promise<void> {
    const allIds = await db()
      .select({ id: userMemoryTable.id, createdAt: userMemoryTable.createdAt })
      .from(userMemoryTable)
      .where(and(eq(userMemoryTable.tenantId, tenantId), eq(userMemoryTable.userId, userId)))
      .orderBy(userMemoryTable.createdAt)

    if (allIds.length <= maxCount) return

    const toDelete = allIds.slice(0, allIds.length - maxCount)
    for (const { id } of toDelete) {
      await db().delete(userMemoryTable).where(eq(userMemoryTable.id, id))
    }
  }
}
