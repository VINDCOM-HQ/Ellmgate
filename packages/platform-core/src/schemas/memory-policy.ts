import z from "zod"

export namespace MemoryPolicy {
  export const RETENTION_DAYS_MAX = 3650
  export const MAX_FACTS_MAX = 100000
  export const DIGEST_TOKENS_MAX = 2000
  export const HALLS_MAX = 64
  export const HALL_CHARS_MAX = 64

  export const DEFAULTS = {
    enabled: false,
    retentionDays: 0,
    maxFactsPerWorkspace: 0,
    disallowedHalls: [] as string[],
    digestTokens: 200,
  } as const

  export function normalizeHall(hall: string): string {
    const mapped = hall
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_]/g, "_")
    return mapped.length === 0 ? "general" : mapped
  }

  const HallName = z
    .string()
    .trim()
    .min(1)
    .max(HALL_CHARS_MAX)
    .regex(/^[A-Za-z0-9_ -]+$/)

  const Halls = z
    .array(HallName)
    .max(HALLS_MAX)
    .transform((halls) => [...new Set(halls.map(normalizeHall))])

  const RetentionDays = z.number().int().min(0).max(RETENTION_DAYS_MAX)
  const MaxFacts = z.number().int().min(0).max(MAX_FACTS_MAX)
  const DigestTokens = z.number().int().min(0).max(DIGEST_TOKENS_MAX)

  export const Settings = z
    .object({
      enabled: z.boolean(),
      retentionDays: RetentionDays,
      maxFactsPerWorkspace: MaxFacts,
      disallowedHalls: z.array(z.string()).max(HALLS_MAX),
      digestTokens: DigestTokens,
    })
    .strict()
    .meta({ ref: "MemoryPolicySettings" })

  export type Settings = z.infer<typeof Settings>

  export const Update = z
    .object({
      enabled: z.boolean().optional(),
      retentionDays: RetentionDays.optional(),
      maxFactsPerWorkspace: MaxFacts.optional(),
      disallowedHalls: Halls.optional(),
      digestTokens: DigestTokens.optional(),
    })
    .strict()
    .meta({ ref: "MemoryPolicyUpdate" })

  export type Update = z.infer<typeof Update>

  export const Import = z
    .object({
      enabled: z.boolean(),
      retentionDays: RetentionDays,
      maxFactsPerWorkspace: MaxFacts,
      disallowedHalls: Halls,
      digestTokens: DigestTokens,
    })
    .strict()
    .meta({ ref: "MemoryPolicyImport" })

  export type Import = z.infer<typeof Import>

  export const Managed = z
    .object({
      enabled: z.boolean(),
      retentionDays: z.number().int().min(0),
      maxFactsPerWorkspace: z.number().int().min(0),
      disallowedHalls: z.array(z.string()),
      digestTokens: z.number().int().min(0).max(DIGEST_TOKENS_MAX),
    })
    .meta({ ref: "MemoryPolicyManaged" })

  export type Managed = z.infer<typeof Managed>

  export const SETTING_KEYS = [
    "enabled",
    "retentionDays",
    "maxFactsPerWorkspace",
    "disallowedHalls",
    "digestTokens",
  ] as const satisfies readonly (keyof Settings)[]

  export function applyUpdate(current: Settings, update: Update): Settings {
    return {
      enabled: update.enabled ?? current.enabled,
      retentionDays: update.retentionDays ?? current.retentionDays,
      maxFactsPerWorkspace: update.maxFactsPerWorkspace ?? current.maxFactsPerWorkspace,
      disallowedHalls: update.disallowedHalls ?? [...current.disallowedHalls],
      digestTokens: update.digestTokens ?? current.digestTokens,
    }
  }

  export function changedKeys(before: Settings, after: Settings): (keyof Settings)[] {
    return SETTING_KEYS.filter((key) => JSON.stringify(before[key]) !== JSON.stringify(after[key]))
  }

  export function toManaged(row: {
    enabled: boolean
    retentionDays: number
    maxFactsPerWorkspace: number
    disallowedHalls: readonly string[]
    digestTokens: number
  }): Managed {
    return {
      enabled: row.enabled,
      retentionDays: row.retentionDays,
      maxFactsPerWorkspace: row.maxFactsPerWorkspace,
      disallowedHalls: [...row.disallowedHalls],
      digestTokens: row.digestTokens,
    }
  }
}
