import { LoggingSettings } from "@vindcom/platform-core/schemas/logging-settings"

export const CLIENT_LOG_LEVELS = ["debug", "info", "warn", "error"] as const
export type ClientLogLevel = (typeof CLIENT_LOG_LEVELS)[number]
export type ClientLogValue = string | number | boolean | null
export type ClientLogFields = Readonly<Record<string, ClientLogValue | undefined>>
export type ClientLogSink = (level: ClientLogLevel, line: string) => void

export type ClientLogOptions = {
  readonly scope: string
  readonly dev: boolean
  readonly managedLevel?: () => ClientLogLevel | undefined
  readonly sink?: ClientLogSink
  readonly clock?: () => Date
}

export type ClientLog = Readonly<Record<ClientLogLevel, (message: string, fields?: ClientLogFields) => string>>

const ERROR_NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/

export function errorNameOf(error: unknown): string {
  if (!(error instanceof Error)) return "NonError"
  return ERROR_NAME.test(error.name) ? error.name : "Error"
}

const SEVERITY: Readonly<Record<ClientLogLevel, number>> = { error: 0, warn: 1, info: 2, debug: 3 }

const managed: { level: ClientLogLevel | undefined; debugUntil: string | undefined } = {
  level: undefined,
  debugUntil: undefined,
}

export function setManagedClientLogLevel(level: ClientLogLevel | undefined, debugUntil?: string): void {
  managed.level = level
  managed.debugUntil = level === undefined ? undefined : debugUntil
}

export function managedClientLogLevel(nowMs: number = Date.now()): ClientLogLevel | undefined {
  if (managed.level === undefined) return undefined
  return LoggingSettings.effectiveLevel(managed.level, managed.debugUntil, nowMs)
}

export function clientLogThreshold(dev: boolean, managedLevel: ClientLogLevel | undefined): ClientLogLevel {
  return managedLevel ?? (dev ? "debug" : "warn")
}

export function clientLogEmits(level: ClientLogLevel, threshold: ClientLogLevel): boolean {
  return SEVERITY[level] <= SEVERITY[threshold]
}

function consoleSink(level: ClientLogLevel, line: string): void {
  switch (level) {
    case "debug":
    case "info":
      console.info(line)
      break
    case "warn":
      console.warn(line)
      break
    case "error":
      console.error(line)
      break
  }
}

function definedFields(fields: ClientLogFields): Record<string, ClientLogValue> {
  return Object.fromEntries(
    Object.entries(fields).filter((entry): entry is [string, ClientLogValue] => entry[1] !== undefined),
  )
}

export function formatClientLogLine(
  timestamp: Date,
  level: ClientLogLevel,
  message: string,
  fields: ClientLogFields = {},
): string {
  const defined = definedFields(fields)
  const suffix = Object.keys(defined).length === 0 ? "" : ` ${JSON.stringify(defined)}`
  return `[${timestamp.toISOString()}] [${level}] ${message}${suffix}`
}

export function createClientLog(options: ClientLogOptions): ClientLog {
  const sink = options.sink ?? consoleSink
  const clock = options.clock ?? (() => new Date())
  const managedLevel = options.managedLevel ?? managedClientLogLevel
  const write = (level: ClientLogLevel) => (message: string, fields?: ClientLogFields) => {
    const line = formatClientLogLine(clock(), level, message, fields)
    if (clientLogEmits(level, clientLogThreshold(options.dev, managedLevel())))
      sink(level, `[${options.scope}] ${line}`)
    return line
  }
  return { debug: write("debug"), info: write("info"), warn: write("warn"), error: write("error") }
}

export const webuiLog: ClientLog = createClientLog({ scope: "webui", dev: import.meta.env.DEV === true })
