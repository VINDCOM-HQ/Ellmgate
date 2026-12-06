import type { ToastOptions } from "@ellmgate-ai/ui/feedback/toast"

export type UpdatePlatform = {
  version?: string
  checkUpdate?: () => Promise<{ updateAvailable: boolean; version?: string; managed?: boolean }>
  update?: () => Promise<void>
  restart: () => Promise<void>
}

export type UpdateCheckResult =
  | { kind: "current"; version: string }
  | { kind: "managed" }
  | { kind: "available"; version: string; installable: boolean }
  | { kind: "failed"; message: string }
  | { kind: "unsupported" }

export async function runUpdateCheck(platform: UpdatePlatform): Promise<UpdateCheckResult> {
  if (!platform.checkUpdate) return { kind: "unsupported" }
  try {
    const result = await platform.checkUpdate()
    if (result.managed) return { kind: "managed" }
    if (!result.updateAvailable) return { kind: "current", version: platform.version ?? "" }
    return { kind: "available", version: result.version ?? "", installable: Boolean(platform.update) }
  } catch (error) {
    return { kind: "failed", message: error instanceof Error ? error.message : String(error) }
  }
}

export async function installAndRestart(platform: UpdatePlatform) {
  if (!platform.update) return
  await platform.update()
  await platform.restart()
}

type UpdateToastKey =
  | "shared.state.requestFailed"
  | "preferences.updates.current.title"
  | "preferences.updates.current.body"
  | "preferences.updates.managed.title"
  | "preferences.updates.managed.body"
  | "updates.ready.later"
  | "updates.ready.install"
  | "updates.ready.title"
  | "updates.ready.body"

type Translate = (key: UpdateToastKey, params?: { version: string }) => string
type Toast = ToastOptions

export function updateToast(outcome: UpdateCheckResult, t: Translate, install: () => Promise<void>): Toast | undefined {
  switch (outcome.kind) {
    case "unsupported":
      return undefined
    case "failed":
      return { title: t("shared.state.requestFailed"), description: outcome.message }
    case "managed":
      return {
        glyph: "circle-info",
        title: t("preferences.updates.managed.title"),
        description: t("preferences.updates.managed.body"),
      }
    case "current":
      return {
        tone: "success",
        glyph: "circle-check",
        title: t("preferences.updates.current.title"),
        description: t("preferences.updates.current.body", { version: outcome.version }),
      }
    case "available": {
      const dismiss = { label: t("updates.ready.later"), onClick: "dismiss" as const }
      const apply = { label: t("updates.ready.install"), onClick: install }
      return {
        sticky: true,
        glyph: "download",
        title: t("updates.ready.title"),
        description: t("updates.ready.body", { version: outcome.version }),
        actions: outcome.installable ? [apply, dismiss] : [dismiss],
      }
    }
  }
}
