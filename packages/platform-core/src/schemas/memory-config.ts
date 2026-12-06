import z from "zod"

export namespace MemoryConfig {
  export const THRESHOLD_PERCENT_MIN = 50
  export const THRESHOLD_PERCENT_MAX = 95
  export const RETENTION_DAYS_MIN = 1
  export const RETENTION_DAYS_MAX = 3650

  export const ThresholdPercent = z.number().int().min(THRESHOLD_PERCENT_MIN).max(THRESHOLD_PERCENT_MAX)
  export const RetentionDays = z.number().int().min(RETENTION_DAYS_MIN).max(RETENTION_DAYS_MAX)

  export const ModelRef = z
    .object({
      providerId: z.string().trim().min(1).max(128),
      modelId: z.string().trim().min(1).max(255),
    })
    .strict()
    .meta({ ref: "MemoryConfigModelRef" })
  export type ModelRef = z.infer<typeof ModelRef>

  export const RETIRED_KEYS = [
    "instructionFilePolicy",
    "sessionMemoryEnabled",
    "sessionMemorySavePath",
    "maxSessionMemoryFiles",
    "projectMemoryEnabled",
    "userMemoryEnabled",
    "customSystemPrompt",
    "preCompactHook",
    "sessionEndHook",
    "sessionStartHook",
  ] as const
  export type RetiredKey = (typeof RETIRED_KEYS)[number]

  export const Settings = z.object({
    autoCompaction: z.boolean().default(true),
    outputPruning: z.boolean().default(true),
    compactionThresholdPercent: ThresholdPercent.nullable().default(null),
    compactionModel: ModelRef.nullable().default(null),
    localSessionRetentionDays: RetentionDays.nullable().default(null),
    gatewaySessionRetentionDays: RetentionDays.nullable().default(null),
    personalisationEnabled: z.boolean().default(false),
    maxMemoriesPerUser: z.number().int().positive().default(100),
    memoryRetentionDays: z.number().int().positive().nullable().default(null),
    autoExtractMemories: z.boolean().default(true),
  })
  export type Settings = z.infer<typeof Settings>

  export const Info = Settings.extend({
    id: z.string().uuid(),
    tenantId: z.string().uuid(),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  }).meta({ ref: "MemoryConfig" })
  export type Info = z.infer<typeof Info>

  export const Update = z
    .object({
      autoCompaction: z.boolean().optional(),
      outputPruning: z.boolean().optional(),
      compactionThresholdPercent: ThresholdPercent.nullable().optional(),
      compactionModel: ModelRef.nullable().optional(),
      localSessionRetentionDays: RetentionDays.nullable().optional(),
      gatewaySessionRetentionDays: RetentionDays.nullable().optional(),
      personalisationEnabled: z.boolean().optional(),
      maxMemoriesPerUser: z.number().int().positive().optional(),
      memoryRetentionDays: z.number().int().positive().nullable().optional(),
      autoExtractMemories: z.boolean().optional(),
    })
    .meta({ ref: "MemoryConfigUpdate" })
  export type Update = z.infer<typeof Update>

  export const Managed = z
    .object({
      autoCompaction: z.boolean().default(true),
      outputPruning: z.boolean().default(true),
      compactionThresholdPercent: ThresholdPercent.nullable().default(null),
      compactionModel: ModelRef.nullable().default(null),
      localSessionRetentionDays: RetentionDays.nullable().default(null),
    })
    .meta({ ref: "MemoryConfigManaged" })
  export type Managed = z.infer<typeof Managed>

  export const ContextPolicy = z
    .object({
      autoCompaction: z.boolean().default(true),
      compactionThresholdPercent: ThresholdPercent.nullable().default(null),
      compactionModel: ModelRef.nullable().default(null),
      gatewaySessionRetentionDays: RetentionDays.nullable().default(null),
    })
    .meta({ ref: "MemoryConfigContextPolicy" })
  export type ContextPolicy = z.infer<typeof ContextPolicy>

  export const DEFAULTS: Settings = Settings.parse({})

  export function toManaged(settings: Settings): Managed {
    return {
      autoCompaction: settings.autoCompaction,
      outputPruning: settings.outputPruning,
      compactionThresholdPercent: settings.compactionThresholdPercent,
      compactionModel: settings.compactionModel,
      localSessionRetentionDays: settings.localSessionRetentionDays,
    }
  }

  export function toContextPolicy(settings: Settings): ContextPolicy {
    return {
      autoCompaction: settings.autoCompaction,
      compactionThresholdPercent: settings.compactionThresholdPercent,
      compactionModel: settings.compactionModel,
      gatewaySessionRetentionDays: settings.gatewaySessionRetentionDays,
    }
  }

  export const CONTEXT_GOVERNANCE_KEYS = [
    "compactionThresholdPercent",
    "compactionModel",
    "localSessionRetentionDays",
    "gatewaySessionRetentionDays",
  ] as const satisfies readonly (keyof Settings)[]

  export function tightensGatewayRetention(before: number | null, after: number | null): boolean {
    return after !== null && (before === null || after < before)
  }

  export function applyUpdate(current: Settings, update: Update): Settings {
    const provided: Partial<Settings> = Object.fromEntries(
      Object.entries(update).filter(([, value]) => value !== undefined),
    )
    return { ...current, ...provided }
  }
}
