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
  }

  export const MIN_INTERVAL_MINUTES = 5
  export const MAX_INTERVAL_MINUTES = 1440
  export const DEFAULT_INTERVAL_MINUTES = 30
  export const MAX_SDK_PACKAGE_PATHS = 8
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

  export const Interval = z.number().int().min(MIN_INTERVAL_MINUTES).max(MAX_INTERVAL_MINUTES)

  export const Sources = z.strictObject({
    installedApps: z.boolean().default(DEFAULT_SOURCES.installedApps),
    cliTools: z.boolean().default(DEFAULT_SOURCES.cliTools),
    localModelServers: z.boolean().default(DEFAULT_SOURCES.localModelServers),
    ideExtensions: z.boolean().default(DEFAULT_SOURCES.ideExtensions),
    browserExtensions: z.boolean().default(DEFAULT_SOURCES.browserExtensions),
    modelFiles: z.boolean().default(DEFAULT_SOURCES.modelFiles),
    sdkPackages: z.boolean().default(DEFAULT_SOURCES.sdkPackages),
  })
  export type Sources = z.infer<typeof Sources>

  export const Discovery = z.object({
    enabled: z.boolean().default(false),
    scanIntervalMinutes: Interval.default(DEFAULT_INTERVAL_MINUTES),
    sources: Sources.default({ ...DEFAULT_SOURCES }),
    sdkPackagePaths: z.array(SdkPackagePath).max(MAX_SDK_PACKAGE_PATHS).default([]),
  })
  export type Discovery = z.infer<typeof Discovery>

  export const Managed = z.strictObject({
    enabled: z.boolean(),
    scanIntervalMinutes: Interval,
    sources: z.strictObject({
      installedApps: z.boolean(),
      cliTools: z.boolean(),
      localModelServers: z.boolean(),
      ideExtensions: z.boolean(),
      browserExtensions: z.boolean(),
      modelFiles: z.boolean(),
      sdkPackages: z.boolean(),
    }),
    sdkPackagePaths: z.array(SdkPackagePath).max(MAX_SDK_PACKAGE_PATHS),
  })
  export type Managed = z.infer<typeof Managed>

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
      })
      .optional(),
    sdkPackagePaths: z.array(SdkPackagePath).max(MAX_SDK_PACKAGE_PATHS).optional(),
  })
  export type Update = z.infer<typeof Update>

  export const DISABLED: Managed = {
    enabled: false,
    scanIntervalMinutes: DEFAULT_INTERVAL_MINUTES,
    sources: { ...DEFAULT_SOURCES },
    sdkPackagePaths: [],
  }

  const Stored = Discovery.catch(() => ({ ...DISABLED, sources: { ...DISABLED.sources } }))

  export function normalise(stored: unknown): Managed {
    const parsed = Stored.parse(stored ?? {})
    return {
      enabled: parsed.enabled,
      scanIntervalMinutes: parsed.scanIntervalMinutes,
      sources: { ...parsed.sources },
      sdkPackagePaths: [...parsed.sdkPackagePaths],
    }
  }

  export function merge(existing: unknown, update: Update): Managed {
    const current = normalise(existing)
    return {
      enabled: update.enabled ?? current.enabled,
      scanIntervalMinutes: update.scanIntervalMinutes ?? current.scanIntervalMinutes,
      sources: { ...current.sources, ...definedOnly(update.sources ?? {}) },
      sdkPackagePaths: update.sdkPackagePaths ? [...update.sdkPackagePaths] : current.sdkPackagePaths,
    }
  }

  function definedOnly(sources: NonNullable<Update["sources"]>): Partial<Record<SourceKey, boolean>> {
    return Object.fromEntries(Object.entries(sources).filter(([, value]) => value !== undefined))
  }
}
