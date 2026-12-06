export type LogLevel = "debug" | "info" | "warn" | "error"

const LEVEL_ORDER: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3 }

export interface LogContext {
  requestId?: string
  traceId?: string
  sessionId?: string
  tenantId?: string
  userId?: string
}

export interface StructuredLogEntry extends LogContext {
  timestamp: string
  level: LogLevel
  message: string
  service: string
  [key: string]: unknown
}

export interface LogSink {
  write(entry: StructuredLogEntry): void | Promise<void>
}

export interface StructuredLoggerOptions {
  service: string
  minLevel?: LogLevel
  sinks?: LogSink[]
  format?: "json" | "text"
}

export interface LogContextStorage {
  getStore(): LogContext | undefined
  run<T>(store: LogContext, fn: () => T): T
}

const SENSITIVE_QUERY_KEYS = new Set([
  "token",
  "secret",
  "password",
  "api_key",
  "apikey",
  "authorization",
  "csrf",
  "key",
])

class SyncLogContextStorage implements LogContextStorage {
  private current: LogContext | undefined

  getStore(): LogContext | undefined {
    return this.current
  }

  run<T>(store: LogContext, fn: () => T): T {
    const previous = this.current
    this.current = store
    try {
      return fn()
    } finally {
      this.current = previous
    }
  }
}

let requestContextStorage: LogContextStorage = new SyncLogContextStorage()

export function setLogContextStorage(storage: LogContextStorage): void {
  requestContextStorage = storage
}

function shouldLog(level: LogLevel, minLevel: LogLevel): boolean {
  return LEVEL_ORDER[level] >= LEVEL_ORDER[minLevel]
}

function formatErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

function consoleSink(entry: StructuredLogEntry): void {
  const line = JSON.stringify(entry)
  switch (entry.level) {
    case "debug":
      console.debug(line)
      break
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

function textSink(entry: StructuredLogEntry): void {
  const context = Object.entries(entry)
    .filter(([key]) => !["timestamp", "level", "message", "service"].includes(key))
    .filter(([, value]) => value !== undefined && value !== null)
    .map(([key, value]) => `${key}=${typeof value === "object" ? JSON.stringify(value) : value}`)
    .join(" ")
  const line = `${entry.timestamp} ${entry.level.toUpperCase()} service=${entry.service} ${context} ${entry.message}\n`
  const stderr = (globalThis as { process?: { stderr?: { write(chunk: string): void } } }).process?.stderr
  if (stderr) {
    stderr.write(line)
  } else {
    console.error(line.trimEnd())
  }
}

export function redactUrlQuery(url: string): string {
  try {
    const parsed = new URL(url, "http://localhost")
    for (const key of [...parsed.searchParams.keys()]) {
      if (SENSITIVE_QUERY_KEYS.has(key.toLowerCase())) {
        parsed.searchParams.set(key, "[redacted]")
      }
    }
    if (parsed.origin === "http://localhost") {
      return `${parsed.pathname}${parsed.search}`
    }
    return parsed.toString()
  } catch {
    return url
  }
}

export function runWithLogContext<T>(context: LogContext, fn: () => T): T {
  const parent = requestContextStorage.getStore() ?? {}
  return requestContextStorage.run({ ...parent, ...context }, fn)
}

export function getLogContext(): LogContext {
  return requestContextStorage.getStore() ?? {}
}

const jsonConsoleSink: LogSink = { write: consoleSink }

export function createStructuredLogger(options: StructuredLoggerOptions) {
  const minLevel = options.minLevel ?? "info"
  const sinks: LogSink[] = options.sinks ?? [jsonConsoleSink]
  const format = options.format ?? "json"

  function invokeSink(sink: LogSink, entry: StructuredLogEntry): void {
    const result = sink.write(entry)
    if (result instanceof Promise) {
      void result.catch(() => {})
    }
  }

  function writeLog(level: LogLevel, message: string, context?: Record<string, unknown>): void {
    if (!shouldLog(level, minLevel)) return

    const active = getLogContext()
    const entry: StructuredLogEntry = {
      timestamp: new Date().toISOString(),
      level,
      message,
      service: options.service,
      ...active,
      ...context,
    }

    for (const sink of sinks) {
      if (format === "text" && sink === jsonConsoleSink) {
        textSink(entry)
        continue
      }
      invokeSink(sink, entry)
    }
  }

  return {
    debug: (message: string, context?: Record<string, unknown>) => writeLog("debug", message, context),
    info: (message: string, context?: Record<string, unknown>) => writeLog("info", message, context),
    warn: (message: string, context?: Record<string, unknown>) => writeLog("warn", message, context),
    error: (message: string, context?: Record<string, unknown>) =>
      writeLog("error", message, {
        ...context,
        ...(context?.error !== undefined ? { error: formatErrorMessage(context.error) } : {}),
      }),
    child: (context: LogContext) => {
      return createStructuredLogger({
        ...options,
        sinks: [
          {
            write: (entry) => {
              const merged = { ...entry, ...context }
              for (const sink of sinks) {
                invokeSink(sink, merged)
              }
            },
          },
        ],
      })
    },
    runWithContext: <T>(context: LogContext, fn: () => T) => runWithLogContext(context, fn),
  }
}

export type StructuredLogger = ReturnType<typeof createStructuredLogger>
