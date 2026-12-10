import z from "zod"

export namespace ShadowAiSettings {
  export const SOURCE_KEYS = [
    "installedApps",
    "cliTools",
    "localModelServers",
    "ideExtensions",
    "browserExtensions",
    "modelFiles",
    "sdkPackages",
    "aiAgents",
    "mcpServers",
    "agentPlugins",
    "apiKeys",
    "agentPosture",
    "accountType",
  ] as const
  export type SourceKey = (typeof SOURCE_KEYS)[number]

  export const DEFAULT_SOURCES: Readonly<Record<SourceKey, boolean>> = {
    installedApps: true,
    cliTools: true,
    localModelServers: true,
    ideExtensions: true,
    browserExtensions: false,
    modelFiles: true,
    sdkPackages: false,
    aiAgents: true,
    mcpServers: true,
    agentPlugins: true,
    apiKeys: true,
    agentPosture: true,
    accountType: true,
  }

  export const SENT_WHILE_ENABLED = [
    "aiAgents",
    "mcpServers",
    "agentPlugins",
    "apiKeys",
  ] as const satisfies readonly SourceKey[]

  export const SENT_WHILE_ON = ["agentPosture", "accountType"] as const satisfies readonly SourceKey[]

  export const MIN_INTERVAL_MINUTES = 5
  export const MAX_INTERVAL_MINUTES = 1440
  export const DEFAULT_INTERVAL_MINUTES = 30
  export const MAX_SDK_PACKAGE_PATHS = 8
  export const MAX_WORK_EMAIL_DOMAINS = 32
  const MAX_PATH_LENGTH = 260

  const CONTROL_OR_NUL = /[\u0000-\u001f\u007f]/
  const PARENT_SEGMENT = /(^|[\\/])\.\.([\\/]|$)/
  const ABSOLUTE_OR_HOME = /^(~[\\/]|\/|[A-Za-z]:[\\/])/

  export const SdkPackagePath = z
    .string()
    .min(2)
    .max(MAX_PATH_LENGTH)
    .refine((value) => !CONTROL_OR_NUL.test(value), "Path must not hold control characters")
    .refine((value) => !PARENT_SEGMENT.test(value), "Path must not hold a parent folder segment")
    .refine((value) => ABSOLUTE_OR_HOME.test(value), "Path must be absolute or start with ~/")

  const DOMAIN_LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"
  const DOMAIN = new RegExp(`^${DOMAIN_LABEL}(?:\\.${DOMAIN_LABEL})+$`)

  export const WorkEmailDomain = z
    .string()
    .trim()
    .toLowerCase()
    .max(253)
    .regex(DOMAIN, "Enter a domain such as example.com")
  export const WorkEmailDomains = z
    .array(WorkEmailDomain)
    .max(MAX_WORK_EMAIL_DOMAINS)
    .transform((domains) => [...new Set(domains)].sort())

  export const Interval = z.number().int().min(MIN_INTERVAL_MINUTES).max(MAX_INTERVAL_MINUTES)

  export const Sources = z.strictObject({
    installedApps: z.boolean().default(DEFAULT_SOURCES.installedApps),
    cliTools: z.boolean().default(DEFAULT_SOURCES.cliTools),
    localModelServers: z.boolean().default(DEFAULT_SOURCES.localModelServers),
    ideExtensions: z.boolean().default(DEFAULT_SOURCES.ideExtensions),
    browserExtensions: z.boolean().default(DEFAULT_SOURCES.browserExtensions),
    modelFiles: z.boolean().default(DEFAULT_SOURCES.modelFiles),
    sdkPackages: z.boolean().default(DEFAULT_SOURCES.sdkPackages),
    aiAgents: z.boolean().default(DEFAULT_SOURCES.aiAgents),
    mcpServers: z.boolean().default(DEFAULT_SOURCES.mcpServers),
    agentPlugins: z.boolean().default(DEFAULT_SOURCES.agentPlugins),
    apiKeys: z.boolean().default(DEFAULT_SOURCES.apiKeys),
    agentPosture: z.boolean().default(DEFAULT_SOURCES.agentPosture),
    accountType: z.boolean().default(DEFAULT_SOURCES.accountType),
  })
  export type Sources = z.infer<typeof Sources>

  export const Discovery = z.object({
    enabled: z.boolean().default(false),
    scanIntervalMinutes: Interval.default(DEFAULT_INTERVAL_MINUTES),
    sources: Sources.default({ ...DEFAULT_SOURCES }),
    sdkPackagePaths: z.array(SdkPackagePath).max(MAX_SDK_PACKAGE_PATHS).default([]),
    workEmailDomains: WorkEmailDomains.default([]),
  })
  export type Discovery = z.infer<typeof Discovery>

  const DeliveredSources = z.strictObject({
    installedApps: z.boolean(),
    cliTools: z.boolean(),
    localModelServers: z.boolean(),
    ideExtensions: z.boolean(),
    browserExtensions: z.boolean(),
    modelFiles: z.boolean(),
    sdkPackages: z.boolean(),
    aiAgents: z.boolean().optional(),
    mcpServers: z.boolean().optional(),
    agentPlugins: z.boolean().optional(),
    apiKeys: z.boolean().optional(),
    agentPosture: z.boolean().optional(),
    accountType: z.boolean().optional(),
  })

  export const Managed = z.strictObject({
    enabled: z.boolean(),
    scanIntervalMinutes: Interval,
    sources: DeliveredSources.required(),
    sdkPackagePaths: z.array(SdkPackagePath).max(MAX_SDK_PACKAGE_PATHS),
    workEmailDomains: z.array(WorkEmailDomain).max(MAX_WORK_EMAIL_DOMAINS),
  })
  export type Managed = z.infer<typeof Managed>

  export const Delivered = Managed.extend({
    sources: DeliveredSources,
    workEmailDomains: z.array(WorkEmailDomain).min(1).max(MAX_WORK_EMAIL_DOMAINS).optional(),
  })
  export type Delivered = z.infer<typeof Delivered>

  export const Update = z.strictObject({
    enabled: z.boolean().optional(),
    scanIntervalMinutes: Interval.optional(),
    sources: z
      .strictObject({
        installedApps: z.boolean().optional(),
        cliTools: z.boolean().optional(),
        localModelServers: z.boolean().optional(),
        ideExtensions: z.boolean().optional(),
        browserExtensions: z.boolean().optional(),
        modelFiles: z.boolean().optional(),
        sdkPackages: z.boolean().optional(),
        aiAgents: z.boolean().optional(),
        mcpServers: z.boolean().optional(),
        agentPlugins: z.boolean().optional(),
        apiKeys: z.boolean().optional(),
        agentPosture: z.boolean().optional(),
        accountType: z.boolean().optional(),
      })
      .optional(),
    sdkPackagePaths: z.array(SdkPackagePath).max(MAX_SDK_PACKAGE_PATHS).optional(),
    workEmailDomains: WorkEmailDomains.optional(),
  })
  export type Update = z.infer<typeof Update>

  export const DISABLED: Managed = {
    enabled: false,
    scanIntervalMinutes: DEFAULT_INTERVAL_MINUTES,
    sources: { ...DEFAULT_SOURCES },
    sdkPackagePaths: [],
    workEmailDomains: [],
  }

  const Stored = Discovery.catch(() => ({ ...DISABLED, sources: { ...DISABLED.sources } }))

  export function normalise(stored: unknown): Managed {
    const parsed = Stored.parse(stored ?? {})
    return {
      enabled: parsed.enabled,
      scanIntervalMinutes: parsed.scanIntervalMinutes,
      sources: { ...parsed.sources },
      sdkPackagePaths: [...parsed.sdkPackagePaths],
      workEmailDomains: [...parsed.workEmailDomains],
    }
  }

  export function merge(existing: unknown, update: Update): Managed {
    const current = normalise(existing)
    return {
      enabled: update.enabled ?? current.enabled,
      scanIntervalMinutes: update.scanIntervalMinutes ?? current.scanIntervalMinutes,
      sources: { ...current.sources, ...definedOnly(update.sources ?? {}) },
      sdkPackagePaths: update.sdkPackagePaths ? [...update.sdkPackagePaths] : current.sdkPackagePaths,
      workEmailDomains: update.workEmailDomains ? [...update.workEmailDomains] : current.workEmailDomains,
    }
  }

  export function delivered(managed: Managed): Delivered {
    const optional = new Set<string>(SENT_WHILE_ENABLED)
    const onOnly = new Set<string>(SENT_WHILE_ON)
    const sent = (key: SourceKey) =>
      onOnly.has(key) ? managed.enabled && managed.sources[key] : managed.enabled || !optional.has(key)
    const sources = Object.fromEntries(SOURCE_KEYS.filter(sent).map((key) => [key, managed.sources[key]]))
    const { workEmailDomains, ...rest } = managed
    const domains = managed.enabled && workEmailDomains.length > 0 ? { workEmailDomains: [...workEmailDomains] } : {}
    return {
      ...rest,
      sources: DeliveredSources.parse(sources),
      sdkPackagePaths: [...managed.sdkPackagePaths],
      ...domains,
    }
  }

  function definedOnly(sources: NonNullable<Update["sources"]>): Partial<Record<SourceKey, boolean>> {
    return Object.fromEntries(Object.entries(sources).filter(([, value]) => value !== undefined))
  }
}
