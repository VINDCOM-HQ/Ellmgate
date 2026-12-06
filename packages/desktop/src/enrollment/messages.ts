import type { EngineEnrollment } from "@vindcom/platform-core/enrollment/engine-enrollment"
import type { EnrollmentFlow } from "@vindcom/platform-core/enrollment/enrollment-flow"
import type { EnrollmentTarget } from "@vindcom/platform-core/enrollment/enrollment-target"

export function enrollmentErrorKey(code: EngineEnrollment.Code) {
  return `desktop.enrollment.error.${code}` as const
}

export function enrollmentWarningKey(warning: EnrollmentTarget.Warning) {
  return `desktop.enrollment.warning.${warning}` as const
}

export function enrollmentInvalidKey(error: EnrollmentTarget.Failure) {
  return `desktop.enrollment.invalid.${error}` as const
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
  readonly tone: "success" | "error" | "info"
  readonly key:
    | ReturnType<typeof enrollmentErrorKey>
    | ReturnType<typeof enrollmentInvalidKey>
    | "desktop.enrollment.outcome.enrolled"
    | "desktop.enrollment.outcome.restarting"
    | "desktop.enrollment.outcome.restartFailed"
    | "desktop.enrollment.outcome.declined"
    | "desktop.enrollment.outcome.busy"
    | "desktop.enrollment.form.missing"
}

function enrolledKey(outcome: { readonly restartRequired: boolean; readonly restarted: boolean }): Notice["key"] {
  if (!outcome.restartRequired) return "desktop.enrollment.outcome.enrolled"
  return outcome.restarted ? "desktop.enrollment.outcome.restarting" : "desktop.enrollment.outcome.restartFailed"
}

export function outcomeNotice(outcome: EnrollmentFlow.Outcome): Notice {
  switch (outcome.kind) {
    case "enrolled":
      return { tone: "success", key: enrolledKey(outcome) }
    case "declined":
      return { tone: "info", key: "desktop.enrollment.outcome.declined" }
    case "busy":
      return { tone: "info", key: "desktop.enrollment.outcome.busy" }
    case "invalid":
      return { tone: "error", key: enrollmentInvalidKey(outcome.error) }
    case "failed":
      return { tone: "error", key: enrollmentErrorKey(outcome.code) }
  }
}
