import { LoggingSettings } from "@vindcom/platform-core/schemas/logging-settings"

export const LOGGING_SETTINGS_PATH = "/api/v1/settings/logging"

export const INHERIT = "inherit"
export const UNSET = "unset"

export type LevelChoice = LoggingSettings.Level | typeof UNSET
export type ComponentChoice = LoggingSettings.Level | typeof INHERIT

export const KEEP_DEBUG_END = "keep"

const HOUR_MS = 60 * 60 * 1000

export const DEBUG_WINDOWS = {
  "1h": HOUR_MS,
  "24h": 24 * HOUR_MS,
  "7d": LoggingSettings.MAX_DEBUG_WINDOW_MS,
} as const satisfies Record<string, number>

export type DebugWindow = keyof typeof DEBUG_WINDOWS
export const DEBUG_WINDOW_KEYS: readonly DebugWindow[] = ["1h", "24h", "7d"]
export type DebugEndChoice = DebugWindow | typeof KEEP_DEBUG_END

export const DEBUG_END_LABELS: Readonly<Record<DebugWindow, string>> = {
  "1h": "1 hour from saving",
  "24h": "24 hours from saving",
  "7d": "7 days from saving",
}

const DEFAULT_DEBUG_END: DebugWindow = "24h"

export type LoggingForm = {
  readonly level: LevelChoice
  readonly components: Readonly<Record<LoggingSettings.Component, ComponentChoice>>
  readonly debugEnd: DebugEndChoice
  readonly savedDebugUntil: string | null
}

export const LEVEL_LABELS: Readonly<Record<LoggingSettings.Level, string>> = {
  error: "Error",
  warn: "Warning",
  info: "Information",
  debug: "Debug",
}

export const COMPONENT_LABELS: Readonly<Record<LoggingSettings.Component, string>> = {
  engine: "Engine",
  tui: "Terminal app (TUI)",
  desktop: "Desktop app",
  vscode: "VS Code extension",
  netproxy: "Sandbox network proxy",
  gateway: "Gateway",
  webui: "WebUI",
}

function parsedLevel(value: string): LoggingSettings.Level | undefined {
  const parsed = LoggingSettings.Level.safeParse(value)
  return parsed.success ? parsed.data : undefined
}

export function levelChoice(value: string): LevelChoice {
  return parsedLevel(value) ?? UNSET
}

export function componentChoice(value: string): ComponentChoice {
  return parsedLevel(value) ?? INHERIT
}

function initialDebugEnd(view: LoggingSettings.View, nowMs: number): DebugEndChoice {
  if (view.debugUntil !== null && !LoggingSettings.debugExpired(view.debugUntil, nowMs)) return KEEP_DEBUG_END
  return DEFAULT_DEBUG_END
}

export function formFromView(view: LoggingSettings.View, nowMs: number = Date.now()): LoggingForm {
  const stored = view.components
  return {
    debugEnd: initialDebugEnd(view, nowMs),
    savedDebugUntil: view.debugUntil,
    level: view.level ?? UNSET,
    components: {
      engine: stored.engine ?? INHERIT,
      tui: stored.tui ?? INHERIT,
      desktop: stored.desktop ?? INHERIT,
      vscode: stored.vscode ?? INHERIT,
      netproxy: stored.netproxy ?? INHERIT,
      gateway: stored.gateway ?? INHERIT,
      webui: stored.webui ?? INHERIT,
    },
  }
}

export function withLevel(form: LoggingForm, level: LevelChoice): LoggingForm {
  return { ...form, level }
}

export function withComponent(
  form: LoggingForm,
  component: LoggingSettings.Component,
  choice: ComponentChoice,
): LoggingForm {
  return { ...form, components: { ...form.components, [component]: choice } }
}

export function withDebugEnd(form: LoggingForm, debugEnd: DebugEndChoice): LoggingForm {
  return { ...form, debugEnd }
}

export function debugEndChoice(value: string, form: LoggingForm): DebugEndChoice {
  if (value === KEEP_DEBUG_END && form.savedDebugUntil !== null) return KEEP_DEBUG_END
  return DEBUG_WINDOW_KEYS.find((key) => key === value) ?? DEFAULT_DEBUG_END
}

function debugUntilFor(form: LoggingForm, nowMs: number): string | undefined {
  if (!usesDebug(form)) return undefined
  if (form.debugEnd === KEEP_DEBUG_END) return form.savedDebugUntil ?? undefined
  return new Date(nowMs + DEBUG_WINDOWS[form.debugEnd]).toISOString()
}

export function updateFromForm(form: LoggingForm, nowMs: number = Date.now()): LoggingSettings.Update {
  if (form.level === UNSET) return { level: null }
  const components = Object.fromEntries(
    LoggingSettings.COMPONENTS.flatMap((component) => {
      const choice = form.components[component]
      return choice === INHERIT ? [] : [[component, choice]]
    }),
  )
  const debugUntil = debugUntilFor(form, nowMs)
  const base = Object.keys(components).length === 0 ? { level: form.level } : { level: form.level, components }
  return debugUntil === undefined ? base : { ...base, debugUntil }
}

function remaining(ms: number): string {
  const minutes = Math.ceil(ms / 60000)
  if (minutes < 60) return `${minutes} min`
  const hours = Math.floor(minutes / 60)
  if (hours < 48) return minutes % 60 === 0 ? `${hours} h` : `${hours} h ${minutes % 60} min`
  return `${Math.floor(hours / 24)} days ${hours % 24} h`
}

export function debugEndStatus(debugUntil: string | null, nowMs: number = Date.now()): string | null {
  if (debugUntil === null) return null
  if (LoggingSettings.debugExpired(debugUntil, nowMs)) {
    return "The saved debug period has ended: debug levels have reverted to Information."
  }
  return `Debug levels revert to Information in ${remaining(Date.parse(debugUntil) - nowMs)}.`
}

export function effectiveLevel(form: LoggingForm, component: LoggingSettings.Component): string {
  const choice = form.components[component]
  if (choice !== INHERIT) return LEVEL_LABELS[choice]
  return form.level === UNSET ? "Built-in default" : LEVEL_LABELS[form.level]
}

export function usesDebug(form: LoggingForm): boolean {
  if (form.level === UNSET) return false
  return (
    form.level === "debug" || LoggingSettings.COMPONENTS.some((component) => form.components[component] === "debug")
  )
}

export function loggingStatusMessage(status: number, fallback: string): string {
  if (status === 401 || status === 403) return "Only administrators can view or change the log levels."
  if (status === 400) return "Choose one of the listed log levels and a debug end within seven days."
  if (status === 409) {
    return "A gateway that synced recently does not support console-managed log levels. Update the gateways and try again."
  }
  return fallback
}
