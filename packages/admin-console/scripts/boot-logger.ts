import { sanitizeLogContext, sanitizeLogString } from "./log-safety"

export type BootLogLevel = "debug" | "info" | "warn" | "error"

const SERVICE = "admin-console"
const LEVEL_ORDER: Readonly<Record<BootLogLevel, number>> = { debug: 0, info: 1, warn: 2, error: 3 }

function minimumLevel(): BootLogLevel {
  const candidate = (process.env.ADMIN_CONSOLE_LOG_LEVEL ?? "").trim().toLowerCase()
  return candidate === "debug" || candidate === "warn" || candidate === "error" ? candidate : "info"
}

export function formatBootLogLine(
  level: BootLogLevel,
  message: string,
  context?: Record<string, unknown>,
  now: Date = new Date(),
): string {
  const safeContext =
    sanitizeLogContext(context, { includeStack: process.env.NODE_ENV === "development", scrubStrings: true }) ?? {}
  return JSON.stringify({
    ...safeContext,
    timestamp: now.toISOString(),
    level,
    message: sanitizeLogString(message),
    service: SERVICE,
  })
}

function write(level: BootLogLevel, message: string, context?: Record<string, unknown>): void {
  if (LEVEL_ORDER[level] < LEVEL_ORDER[minimumLevel()]) return
  try {
    const stream = level === "warn" || level === "error" ? process.stderr : process.stdout
    stream.write(`${formatBootLogLine(level, message, context)}\n`)
  } catch {
    return
  }
}

export const bootLogger = {
  debug: (message: string, context?: Record<string, unknown>) => write("debug", message, context),
  info: (message: string, context?: Record<string, unknown>) => write("info", message, context),
  warn: (message: string, context?: Record<string, unknown>) => write("warn", message, context),
  error: (message: string, context?: Record<string, unknown>) => write("error", message, context),
}
