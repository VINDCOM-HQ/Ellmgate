import z from "zod"

export namespace LoggingSettings {
  export const LEVELS = ["error", "warn", "info", "debug"] as const
  export const Level = z.enum(LEVELS)
  export type Level = z.infer<typeof Level>

  export const ENGINE_COMPONENTS = ["engine", "tui", "desktop", "vscode", "netproxy"] as const
  export type EngineComponent = (typeof ENGINE_COMPONENTS)[number]

  export const COMPONENTS = [...ENGINE_COMPONENTS, "gateway", "webui"] as const
  export const Component = z.enum(COMPONENTS)
  export type Component = z.infer<typeof Component>

  export const Components = z.strictObject({
    engine: Level.optional(),
    tui: Level.optional(),
    desktop: Level.optional(),
    vscode: Level.optional(),
    netproxy: Level.optional(),
    gateway: Level.optional(),
    webui: Level.optional(),
  })
  export type Components = z.infer<typeof Components>

  export const MAX_DEBUG_WINDOW_MS = 7 * 24 * 60 * 60 * 1000
  export const MAX_TIMER_MS = 2_147_483_647

  export const DebugUntil = z.iso.datetime()
  export type DebugUntil = z.infer<typeof DebugUntil>

  export const Setting = z.strictObject({
    level: Level,
    components: Components.optional(),
    debugUntil: DebugUntil.optional(),
  })
  export type Setting = z.infer<typeof Setting>

  export const ManagedComponents = z.strictObject({
    engine: Level.optional(),
    tui: Level.optional(),
    desktop: Level.optional(),
    vscode: Level.optional(),
    netproxy: Level.optional(),
  })
  export type ManagedComponents = z.infer<typeof ManagedComponents>

  export const Managed = z.strictObject({
    level: Level,
    components: ManagedComponents.optional(),
    debugUntil: DebugUntil.optional(),
  })
  export type Managed = z.infer<typeof Managed>

  export const LevelOnly = z.strictObject({ level: Level, debugUntil: DebugUntil.optional() })
  export type LevelOnly = z.infer<typeof LevelOnly>

  function anyDebug(level: Level | null, components: Partial<Record<Component, Level>> | undefined): boolean {
    return level === "debug" || Object.values(components ?? {}).includes("debug")
  }

  export const Update = z
    .strictObject({ level: Level.nullable(), components: Components.optional(), debugUntil: DebugUntil.optional() })
    .refine((update) => update.level !== null || Object.keys(update.components ?? {}).length === 0, {
      message: "Choose a default level before setting a component level",
      path: ["components"],
    })
    .refine((update) => update.debugUntil === undefined || anyDebug(update.level, update.components), {
      message: "Set a debug level before choosing when debug ends",
      path: ["debugUntil"],
    })
    .refine((update) => update.debugUntil !== undefined || !anyDebug(update.level, update.components), {
      message: "A debug level needs an end at most seven days ahead",
      path: ["debugUntil"],
    })
  export type Update = z.infer<typeof Update>

  export function debugUntilIssue(debugUntil: string, nowMs: number): string | undefined {
    const untilMs = Date.parse(debugUntil)
    if (!Number.isFinite(untilMs) || untilMs <= nowMs) return "Must be in the future"
    if (untilMs - nowMs > MAX_DEBUG_WINDOW_MS) return "Must be at most seven days ahead"
    return undefined
  }

  export const View = z.strictObject({
    level: Level.nullable(),
    components: Components,
    debugUntil: z.string().nullable(),
    updatedAt: z.string().nullable(),
  })
  export type View = z.infer<typeof View>

  export const UNCONFIGURED: View = { level: null, components: {}, debugUntil: null, updatedAt: null }

  const RANK: Readonly<Record<Level, number>> = { error: 0, warn: 1, info: 2, debug: 3 }

  export function emits(level: Level, threshold: Level): boolean {
    return RANK[level] <= RANK[threshold]
  }

  export function stricter(a: Level, b: Level): Level {
    return RANK[a] <= RANK[b] ? a : b
  }

  function definedEntries<K extends string>(
    keys: readonly K[],
    components: Partial<Record<K, Level>> | undefined,
  ): Array<[K, Level]> {
    return keys.flatMap((key) => {
      const value = components?.[key]
      return value === undefined ? [] : [[key, value] as [K, Level]]
    })
  }

  export function normalisedComponents(components: Components | undefined): Components {
    return Object.fromEntries(definedEntries(COMPONENTS, components))
  }

  export function levelFor(setting: Setting, component: Component): Level {
    return setting.components?.[component] ?? setting.level
  }

  function withDebugUntil<T extends object>(block: T, carries: boolean, debugUntil: string | undefined) {
    return carries && debugUntil !== undefined ? { ...block, debugUntil } : block
  }

  export function managedFor(setting: Setting): Managed {
    const entries = definedEntries(ENGINE_COMPONENTS, setting.components)
    const components: ManagedComponents = Object.fromEntries(entries)
    const block = entries.length === 0 ? { level: setting.level } : { level: setting.level, components }
    return withDebugUntil(block, anyDebug(setting.level, components), setting.debugUntil)
  }

  function levelOnlyFor(setting: Setting, component: Component): LevelOnly {
    const level = levelFor(setting, component)
    return withDebugUntil({ level }, level === "debug", setting.debugUntil)
  }

  export function gatewayFor(setting: Setting): LevelOnly {
    return levelOnlyFor(setting, "gateway")
  }

  export function webuiFor(setting: Setting): LevelOnly {
    return levelOnlyFor(setting, "webui")
  }

  export function debugExpired(debugUntil: string | undefined, nowMs: number): boolean {
    if (debugUntil === undefined) return false
    const untilMs = Date.parse(debugUntil)
    return !Number.isFinite(untilMs) || nowMs >= untilMs
  }

  export function effectiveLevel(level: Level, debugUntil: string | undefined, nowMs: number): Level {
    return level === "debug" && debugExpired(debugUntil, nowMs) ? "info" : level
  }

  export function revertDelayMs(level: Level, debugUntil: string | undefined, nowMs: number): number | undefined {
    if (level !== "debug" || debugUntil === undefined || debugExpired(debugUntil, nowMs)) return undefined
    return Math.min(Date.parse(debugUntil) - nowMs, MAX_TIMER_MS)
  }

  export function deliveredLevel(logging: Managed | undefined, component: EngineComponent): Level | undefined {
    if (!logging) return undefined
    return logging.components?.[component] ?? logging.level
  }

  export function clientLevel(
    logging: Managed | undefined,
    component: EngineComponent,
    nowMs: number = Date.now(),
  ): Level | undefined {
    const level = deliveredLevel(logging, component)
    return level === undefined ? undefined : effectiveLevel(level, logging?.debugUntil, nowMs)
  }

  export function clientRevertDelayMs(
    logging: Managed | undefined,
    component: EngineComponent,
    nowMs: number = Date.now(),
  ): number | undefined {
    const level = deliveredLevel(logging, component)
    return level === undefined ? undefined : revertDelayMs(level, logging?.debugUntil, nowMs)
  }

  const EffectiveSettingsLogging = z.object({ logging: Managed.nullish() })

  export function fromEffectiveSettings(settings: unknown): Managed | undefined {
    const parsed = EffectiveSettingsLogging.safeParse(settings)
    return parsed.success ? (parsed.data.logging ?? undefined) : undefined
  }
}
