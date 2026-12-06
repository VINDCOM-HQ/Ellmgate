import z from "zod"

export namespace UserMemory {
  export const Category = z.enum(["preference", "context", "fact", "working_pattern", "expertise"])
  export type Category = z.infer<typeof Category>

  export const Source = z.enum(["inferred", "session_summary", "explicit"])
  export type Source = z.infer<typeof Source>

  export const ExpertiseLevel = z.enum(["junior", "mid", "senior", "principal", "unknown"])
  export type ExpertiseLevel = z.infer<typeof ExpertiseLevel>

  export const ResponseStyle = z.enum(["concise", "detailed", "technical", "conversational"])
  export type ResponseStyle = z.infer<typeof ResponseStyle>

  export const Entry = z
    .object({
      id: z.string().uuid(),
      tenantId: z.string().uuid(),
      userId: z.string().uuid(),
      content: z.string().min(1).max(4000),
      category: Category.default("context"),
      source: Source.default("inferred"),
      confidence: z.number().min(0).max(1).default(1.0),
      accessCount: z.number().int().min(0).default(0),
      lastAccessedAt: z.string().datetime().nullable().default(null),
      expiresAt: z.string().datetime().nullable().default(null),
      createdAt: z.string().datetime(),
      updatedAt: z.string().datetime(),
    })
    .meta({ ref: "UserMemoryEntry" })

  export type Entry = z.infer<typeof Entry>

  export const Create = z
    .object({
      content: z.string().min(1).max(4000),
      category: Category.default("context"),
      source: Source.default("inferred"),
      confidence: z.number().min(0).max(1).default(1.0),
      expiresAt: z.string().datetime().nullable().optional(),
    })
    .meta({ ref: "UserMemoryCreate" })

  export type Create = z.infer<typeof Create>

  export const ScoredEntry = Entry.extend({
    score: z.number().min(0).max(1),
  }).meta({ ref: "UserMemoryScoredEntry" })

  export type ScoredEntry = z.infer<typeof ScoredEntry>

  export const BehaviourProfile = z
    .object({
      id: z.string().uuid(),
      tenantId: z.string().uuid(),
      userId: z.string().uuid(),
      expertiseLevel: ExpertiseLevel.nullable().default(null),
      preferredResponseStyle: ResponseStyle.nullable().default(null),
      domainKeywords: z.array(z.string()).default([]),
      totalSessions: z.number().int().min(0).default(0),
      lastSessionAt: z.string().datetime().nullable().default(null),
      createdAt: z.string().datetime(),
      updatedAt: z.string().datetime(),
    })
    .meta({ ref: "UserBehaviourProfile" })

  export type BehaviourProfile = z.infer<typeof BehaviourProfile>

  export const ProfileUpdate = z
    .strictObject({
      expertiseLevel: ExpertiseLevel.nullable().optional(),
      preferredResponseStyle: ResponseStyle.nullable().optional(),
      domainKeywords: z.array(z.string().min(1).max(128)).max(50).optional(),
    })
    .meta({ ref: "UserBehaviourProfileUpdate" })

  export type ProfileUpdate = z.infer<typeof ProfileUpdate>

  export function scoreEntry(entry: {
    confidence: number
    accessCount: number
    lastAccessedAt: string | Date | null
    createdAt: string | Date
  }): number {
    const now = Date.now()
    const lastMs = entry.lastAccessedAt ? new Date(entry.lastAccessedAt).getTime() : new Date(entry.createdAt).getTime()
    const daysSince = (now - lastMs) / (1000 * 60 * 60 * 24)
    const recencyFactor = 1 / (1 + daysSince / 30)
    const frequencyFactor = Math.min(entry.accessCount / 20, 1.0)
    return 0.4 * recencyFactor + 0.3 * frequencyFactor + 0.3 * entry.confidence
  }
}
