import z from "zod"
import { ManagedConfigV2 } from "../config/managed-config-v2"

export namespace AppDefaultAgents {
  export const APPS = ManagedConfigV2.ClientApp.options

  export type App = ManagedConfigV2.ClientApp

  export const AgentName = z
    .string()
    .min(1)
    .max(128)
    .regex(/^[a-z0-9][a-z0-9-]*$/)

  export const Settings = z.strictObject({
    desktop: AgentName.optional(),
    tui: AgentName.optional(),
    vscode: AgentName.optional(),
    webui: AgentName.optional(),
    bots: AgentName.optional(),
  })
  export type Settings = z.infer<typeof Settings>

  export const Update = z.strictObject({
    desktop: AgentName.nullable().optional(),
    tui: AgentName.nullable().optional(),
    vscode: AgentName.nullable().optional(),
    webui: AgentName.nullable().optional(),
    bots: AgentName.nullable().optional(),
  })
  export type Update = z.infer<typeof Update>

  export const LABELS: Readonly<Record<App, string>> = {
    desktop: "Desktop",
    tui: "Terminal (TUI)",
    vscode: "VS Code",
    webui: "Web chat",
    bots: "Bots",
  }

  export function stored(value: unknown): Settings {
    const parsed = Settings.safeParse(value)
    return parsed.success ? parsed.data : {}
  }

  export function apply(current: Settings, update: Update): Settings {
    const merged = APPS.map((app) => {
      const next = app in update ? update[app] : current[app]
      return [app, next ?? undefined] as const
    }).filter((entry): entry is readonly [App, string] => entry[1] !== undefined)
    return Object.fromEntries(merged)
  }

  export function named(settings: Settings): string[] {
    return [...new Set(APPS.flatMap((app) => (settings[app] ? [settings[app]] : [])))]
  }

  export function forApp(settings: Settings, fallback: string | null | undefined, app: App): string | undefined {
    return settings[app] ?? (fallback && fallback.length > 0 ? fallback : undefined)
  }
}
