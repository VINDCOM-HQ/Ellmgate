import { join, resolve } from "node:path"
import {
  createStructuredLogger,
  runWithLogContext,
  type LogContext,
  type LogLevel,
  type StructuredLogEntry,
} from "@ellmgate-ai/util/structured-logger"
import { redactAttributes, redactLogMessage } from "./observability-redaction"
import { RotatingLogFile } from "./rotating-log-file"
import { ApplicationLogSinkLoader } from "./application-log-sink-loader"
import { safeErrorLogFields, sanitizeErrorContext } from "./safe-error"
import { neutraliseControlChars } from "../../../scripts/log-safety"
import { TelemetryBuffer } from "./telemetry-buffer"

const SERVICE = "admin-console"
const LOG_DIR = process.env.ADMIN_CONSOLE_LOG_DIR ?? resolve("logs")
const LOG_FILE = join(LOG_DIR, "admin-console.log")
const LOG_LEVELS = ["debug", "info", "warn", "error"] as const
type ConsoleLogLevel = (typeof LOG_LEVELS)[number]

export function resolveConsoleLogLevel(raw: string | undefined): ConsoleLogLevel {
  const candidate = (raw ?? "").trim().toLowerCase()
  return LOG_LEVELS.find((level) => level === candidate) ?? "info"
}

const MIN_LEVEL = resolveConsoleLogLevel(process.env.ADMIN_CONSOLE_LOG_LEVEL)

function writeConsoleLine(level: LogLevel, line: string): void {
  switch (level) {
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

function emergencyLine(level: LogLevel, message: string, context: Record<string, unknown>): string {
  return JSON.stringify({ timestamp: new Date().toISOString(), level, message, service: SERVICE, ...context })
}

const rotatingFile = new RotatingLogFile(LOG_FILE)
const fileBuffer = new TelemetryBuffer<string>((lines) => rotatingFile.write(lines))
const applicationLogSink = new ApplicationLogSinkLoader({
  load: () => import("./application-log-sink"),
  now: () => Date.now(),
  report: (error) =>
    writeConsoleLine("error", emergencyLine("error", "application log sink unavailable", safeErrorLogFields(error))),
})

export function localLogHealth() {
  return {
    ...fileBuffer.health(),
    applicationSinkFailures: applicationLogSink.failureCount(),
    applicationSinkDropped: applicationLogSink.droppedCount(),
  }
}

function forwardToApplicationLog(entry: StructuredLogEntry): void {
  void applicationLogSink
    .load()
    .then((sink) => sink.enqueueApplicationLog(entry))
    .catch(() => undefined)
}

export async function drainTelemetryLogs() {
  return Promise.allSettled([fileBuffer.drain(), applicationLogSink.load().then((sink) => sink.drainApplicationLogs())])
}

export function redactStructuredLog(entry: StructuredLogEntry): StructuredLogEntry {
  const sanitized = { ...entry, ...redactAttributes(entry), message: redactLogMessage(entry.message).slice(0, 8192) }
  if (Buffer.byteLength(JSON.stringify(sanitized)) <= 24_576) return sanitized
  return {
    timestamp: entry.timestamp,
    level: entry.level,
    service: entry.service,
    message: sanitized.message,
    truncated: true,
  }
}

function writeEntry(entry: StructuredLogEntry): void {
  try {
    const sanitized = redactStructuredLog(entry)
    const line = JSON.stringify(sanitized)
    writeConsoleLine(entry.level, line)
    fileBuffer.enqueue(line + "\n")
    forwardToApplicationLog(sanitized)
  } catch {
    writeConsoleLine(entry.level, emergencyLine(entry.level, "log entry dropped: unserializable", {}))
  }
}

const baseLogger = createStructuredLogger({
  service: SERVICE,
  minLevel: MIN_LEVEL,
  sinks: [{ write: writeEntry }],
})

export function runWithRequestContext<T>(requestId: string, fn: () => T): T {
  return runWithLogContext({ requestId }, fn)
}

function safely(level: LogLevel, message: string, context?: Record<string, unknown>): void {
  try {
    baseLogger[level](neutraliseControlChars(message), sanitizeErrorContext(context))
  } catch {
    writeConsoleLine(level, emergencyLine(level, "log entry dropped: unserializable", {}))
  }
}

export const logger = {
  debug: (message: string, context?: Record<string, unknown>) => safely("debug", message, context),
  info: (message: string, context?: Record<string, unknown>) => safely("info", message, context),
  warn: (message: string, context?: Record<string, unknown>) => safely("warn", message, context),
  error: (message: string, context?: Record<string, unknown>) => safely("error", message, context),
  runWithContext: <T>(context: LogContext, fn: () => T) => baseLogger.runWithContext(context, fn),
}
