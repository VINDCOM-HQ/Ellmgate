import type { EngineEnrollment } from "@vindcom/platform-core/enrollment/engine-enrollment"

export function enrollmentErrorKey(code: EngineEnrollment.Code) {
  return `desktop.enrollment.error.${code}` as const
}

export function enrollmentStateKey(state: EngineEnrollment.Status["state"]) {
  return `desktop.enrollment.state.${state}` as const
}

export type UserKeySummary = {
  readonly key:
    | "desktop.enrollment.userKey.machineAttested"
    | "desktop.enrollment.userKey.asserted"
    | "desktop.enrollment.userKey.none"
    | "desktop.enrollment.userKey.blocked"
    | "desktop.enrollment.userKey.capReached"
  readonly tone: string
  readonly attestedMinutes?: number
}

const SECONDS_PER_MINUTE = 60

export function userKeySummary(userKey: EngineEnrollment.Status["userKey"]): UserKeySummary | null {
  if (!userKey) return null
  switch (userKey.state) {
    case "active":
      if (userKey.binding === "machine_attested") {
        const age = userKey.attestedAgeSeconds
        return {
          key: "desktop.enrollment.userKey.machineAttested",
          tone: "text-success",
          ...(age === undefined ? {} : { attestedMinutes: Math.floor(age / SECONDS_PER_MINUTE) }),
        }
      }
      return { key: "desktop.enrollment.userKey.asserted", tone: "text-muted-foreground" }
    case "none":
      return { key: "desktop.enrollment.userKey.none", tone: "text-muted-foreground" }
    case "blocked":
      return { key: "desktop.enrollment.userKey.blocked", tone: "text-destructive" }
    case "cap_reached":
      return { key: "desktop.enrollment.userKey.capReached", tone: "text-warning" }
  }
}

export type Notice = {
  readonly tone: "error" | "info"
  readonly key: ReturnType<typeof enrollmentErrorKey> | "desktop.enrollment.adminRequired"
}

export const ADMINISTRATOR_REQUIRED_NOTICE: Notice = { tone: "error", key: "desktop.enrollment.adminRequired" }
