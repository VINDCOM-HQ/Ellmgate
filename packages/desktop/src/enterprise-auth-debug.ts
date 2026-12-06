import { LoggingSettings } from "@vindcom/platform-core/schemas/logging-settings"
import { commands } from "./bindings"

export const DEBUG_LOG_LEVELS = ["debug", "info", "warn", "error"] as const
export type DebugLogLevel = (typeof DEBUG_LOG_LEVELS)[number]

export type DebugLogEntry = { readonly level: DebugLogLevel; readonly message: string }

export type DebugLogOptions = {
  readonly threshold: () => DebugLogLevel
  readonly write: (level: DebugLogLevel, message: string) => Promise<unknown>
  readonly consoleEnabled: () => boolean
  readonly consoleSink?: (level: DebugLogLevel, line: string) => void
  readonly clock?: () => Date
  readonly flushIntervalMs?: number
  readonly maxPending?: number
}

export type DebugLog = Readonly<Record<DebugLogLevel, (...parts: unknown[]) => void>> & {
  readonly flush: () => Promise<void>
  readonly dropped: () => number
}

const FLUSH_INTERVAL_MS = 100
export const MAX_PENDING_DEBUG_LINES = 500

export function debugLogThreshold(dev: boolean, managed: DebugLogLevel | undefined): DebugLogLevel {
  return managed ?? (dev ? "debug" : "info")
}

export function debugLogRecords(level: DebugLogLevel, threshold: DebugLogLevel): boolean {
  return LoggingSettings.emits(level, threshold)
}

function describePart(part: unknown): string {
  if (typeof part === "string") return part
  try {
    return JSON.stringify(part) ?? String(part)
  } catch {
    return String(part)
  }
}

function defaultConsoleSink(level: DebugLogLevel, line: string): void {
  if (level === "error") console.error(line)
  else if (level === "warn") console.warn(line)
  else console.info(line)
}

export function createDebugLog(options: DebugLogOptions): DebugLog {
  const pending: DebugLogEntry[] = []
  const timer: { handle: ReturnType<typeof setTimeout> | null } = { handle: null }
  const drops = { total: 0, unreported: 0 }
  const maxPending = Math.max(1, options.maxPending ?? MAX_PENDING_DEBUG_LINES)
  const clock = options.clock ?? (() => new Date())
  const consoleSink = options.consoleSink ?? defaultConsoleSink

  async function flush(): Promise<void> {
    if (timer.handle) {
      clearTimeout(timer.handle)
      timer.handle = null
    }
    const unreported = drops.unreported
    drops.unreported = 0
    const notice: DebugLogEntry[] =
      unreported === 0
        ? []
        : [{ level: "warn", message: `debug log dropped ${unreported} lines while the log writer was behind` }]
    const batch = [...notice, ...pending.splice(0, pending.length)]
    for (const entry of batch) {
      await options.write(entry.level, entry.message).catch(() => undefined)
    }
  }

  function scheduleFlush(): void {
    if (timer.handle) return
    timer.handle = setTimeout(() => {
      timer.handle = null
      void flush()
    }, options.flushIntervalMs ?? FLUSH_INTERVAL_MS)
  }

  const record =
    (level: DebugLogLevel) =>
    (...parts: unknown[]): void => {
      if (!debugLogRecords(level, options.threshold())) return
      const message = parts.map(describePart).join(" ")
      if (options.consoleEnabled())
        consoleSink(level, `[enterprise-debug ${clock().toISOString()}] [${level}] ${message}`)
      if (pending.length >= maxPending) {
        pending.shift()
        drops.total += 1
        drops.unreported += 1
      }
      pending.push({ level, message })
      scheduleFlush()
    }

  return {
    debug: record("debug"),
    info: record("info"),
    warn: record("warn"),
    error: record("error"),
    flush,
    dropped: () => drops.total,
  }
}

function debugConsoleRequested(): boolean {
  if ((globalThis as { __ELLMGATE_DEBUG__?: boolean }).__ELLMGATE_DEBUG__ === true) return true
  try {
    return globalThis.localStorage?.getItem("ellmgate:debug") === "1"
  } catch {
    return false
  }
}

export function debugConsoleSwitch(dev: boolean, requested: () => boolean): boolean {
  return dev && requested()
}

const DEV_BUILD = import.meta.env.DEV === true

const managed: { level: DebugLogLevel | undefined; debugUntil: string | undefined } = {
  level: undefined,
  debugUntil: undefined,
}

export function applyManagedDebugLogLevel(level: DebugLogLevel | undefined, debugUntil?: string): void {
  managed.level = level
  managed.debugUntil = level === undefined ? undefined : debugUntil
}

export function managedDebugLogLevel(nowMs: number = Date.now()): DebugLogLevel | undefined {
  if (managed.level === undefined) return undefined
  return LoggingSettings.effectiveLevel(managed.level, managed.debugUntil, nowMs)
}

export const debugLog: DebugLog = createDebugLog({
  threshold: () => debugLogThreshold(DEV_BUILD, managedDebugLogLevel()),
  write: (level, message) => commands.writeDebugLog(level, message),
  consoleEnabled: () => debugConsoleSwitch(DEV_BUILD, debugConsoleRequested),
})

export async function flushDebugLog(): Promise<void> {
  await debugLog.flush()
}
