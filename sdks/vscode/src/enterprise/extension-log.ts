import type * as vscode from "vscode"
import { LoggingSettings } from "@vindcom/platform-core/schemas/logging-settings"

export type ExtensionLogLevel = LoggingSettings.Level

export type ExtensionLog = Pick<vscode.LogOutputChannel, "debug" | "info" | "warn" | "error">

export type ExtensionLogChannel = ExtensionLog & { readonly logLevel?: number }

export const EXTENSION_LOG_CHANNEL = "Ellmgate"

const CHANNEL_LEVEL_OFF = 0
const CHANNEL_LEVEL_DEBUG = 2
const CHANNEL_LEVEL_INFO = 3
const CHANNEL_LEVEL_WARNING = 4

const SILENT: ExtensionLog = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
}

const binding: {
  channel: ExtensionLogChannel | null
  managed: ExtensionLogLevel | undefined
  debugUntil: string | undefined
} = {
  channel: null,
  managed: undefined,
  debugUntil: undefined,
}

export function channelThreshold(logLevel: number | undefined): ExtensionLogLevel | null {
  if (logLevel === undefined) return "debug"
  if (logLevel === CHANNEL_LEVEL_OFF) return null
  if (logLevel <= CHANNEL_LEVEL_DEBUG) return "debug"
  if (logLevel === CHANNEL_LEVEL_INFO) return "info"
  if (logLevel === CHANNEL_LEVEL_WARNING) return "warn"
  return "error"
}

export function effectiveThreshold(
  managed: ExtensionLogLevel | undefined,
  channelLogLevel: number | undefined,
): ExtensionLogLevel | null {
  const channel = channelThreshold(channelLogLevel)
  if (channel === null) return null
  return managed === undefined ? channel : LoggingSettings.stricter(managed, channel)
}

function emits(level: ExtensionLogLevel): boolean {
  const threshold = effectiveThreshold(managedLogLevel(), binding.channel?.logLevel)
  return threshold !== null && LoggingSettings.emits(level, threshold)
}

const FILTERED: ExtensionLog = {
  debug: (message, ...args) => {
    if (emits("debug")) binding.channel?.debug(message, ...args)
  },
  info: (message, ...args) => {
    if (emits("info")) binding.channel?.info(message, ...args)
  },
  warn: (message, ...args) => {
    if (emits("warn")) binding.channel?.warn(message, ...args)
  },
  error: (error, ...args) => {
    if (emits("error")) binding.channel?.error(error, ...args)
  },
}

export function bindExtensionLog(channel: ExtensionLogChannel): vscode.Disposable {
  binding.channel = channel
  return {
    dispose: () => {
      if (binding.channel === channel) binding.channel = null
    },
  }
}

export function applyManagedLogLevel(level: ExtensionLogLevel | undefined, debugUntil?: string): void {
  binding.managed = level
  binding.debugUntil = level === undefined ? undefined : debugUntil
}

export function managedLogLevel(nowMs: number = Date.now()): ExtensionLogLevel | undefined {
  if (binding.managed === undefined) return undefined
  return LoggingSettings.effectiveLevel(binding.managed, binding.debugUntil, nowMs)
}

export function extensionLog(): ExtensionLog {
  return binding.channel ? FILTERED : SILENT
}
