import type { EngineEnrollment } from "@vindcom/platform-core/enrollment/engine-enrollment"
import type { ReleasePolicy } from "../enterprise/release-policy"
import { BOOT_PROBLEM_LIMITS, type BootAction, type BootProblem } from "./protocol"

export namespace StartupGuidance {
  export type Action = BootAction

  export type Problem =
    | { readonly kind: "engine"; readonly reason: string }
    | {
        readonly kind: "settings"
        readonly code: string
        readonly enrolment?: Pick<EngineEnrollment.Status, "state" | "consoleUrl" | "consoleHost">
      }
    | { readonly kind: "activation" }

  export type View = {
    readonly title: string
    readonly lines: readonly string[]
    readonly detail?: string
    readonly actions: readonly Action[]
  }

  type Cause =
    | { readonly kind: "noConsole" }
    | { readonly kind: "notEnrolled"; readonly console: string }
    | { readonly kind: "otherConsole"; readonly enrolledWith?: string; readonly confirmed: boolean }
    | { readonly kind: "enrolledElsewhere"; readonly inUse?: string }
    | { readonly kind: "consoleAddressMismatch"; readonly console?: string }
    | { readonly kind: "trustSetAside"; readonly console?: string }
    | { readonly kind: "policyInvalid" }
    | { readonly kind: "enrolmentUnavailable" }
    | { readonly kind: "revoked"; readonly console?: string }
    | { readonly kind: "unreachable"; readonly console?: string }
    | { readonly kind: "unusable" }
    | { readonly kind: "engine" }

  const NOT_ENROLLED_CODES: readonly string[] = ["enrolled_device_required", "console_not_configured"]
  const OTHER_CONSOLE_CODES: readonly string[] = ["deployment_mismatch", "fingerprint_mismatch"]
  const ENROLLED_ELSEWHERE_CODE = "enrolled_console_mismatch"
  const CONSOLE_ADDRESS_CODE = "console_mismatch"
  const TRUST_SET_ASIDE_CODE = "trust_store_set_aside"
  const POLICY_INVALID_CODE = "machine_policy_invalid"
  const ENROLMENT_UNAVAILABLE_CODE = "enrollment_state_unavailable"
  const NAMED_CONSOLE_CODES: readonly string[] = [ENROLLED_ELSEWHERE_CODE, CONSOLE_ADDRESS_CODE, TRUST_SET_ASIDE_CODE]
  const UNVERIFIED_CODE = "sign_in_settings_unverified"
  const REVOKED_CODE = "enrollment_revoked"
  const UNUSABLE_CODES: readonly string[] = [
    "console_misconfigured",
    "console_response_too_large",
    "console_invalid_response",
    "settings_refused",
  ]

  const ENROL = '"Ellmgate: Enrol Device"'
  const STATUS = '"Ellmgate: Enrolment Status"'
  const UNENROL = '"Ellmgate: Unenrol Device"'
  const LOCAL_CONSOLE = "http://127.0.0.1:5000"

  export function needsEnrolmentStatus(code: string): boolean {
    return (
      NOT_ENROLLED_CODES.includes(code) ||
      OTHER_CONSOLE_CODES.includes(code) ||
      NAMED_CONSOLE_CODES.includes(code) ||
      code === UNVERIFIED_CODE ||
      code === REVOKED_CODE
    )
  }

  type Enrolment = NonNullable<Extract<Problem, { kind: "settings" }>["enrolment"]>

  function consoleOf(enrolment: Enrolment | undefined): string | undefined {
    return enrolment?.consoleUrl ?? enrolment?.consoleHost
  }

  function fromState(enrolment: Enrolment, unverified: boolean): Cause | undefined {
    const enrolledWith = consoleOf(enrolment)
    if (enrolment.state === "mismatch") return { kind: "otherConsole", enrolledWith, confirmed: true }
    if (enrolment.state === "revoked") return { kind: "revoked", console: enrolledWith }
    if (enrolment.state === "enrolled" || unverified) return { kind: "otherConsole", enrolledWith, confirmed: false }
    return undefined
  }

  function namedCause(code: string, console: string | undefined): Cause | undefined {
    switch (code) {
      case ENROLLED_ELSEWHERE_CODE:
        return { kind: "enrolledElsewhere", inUse: console }
      case CONSOLE_ADDRESS_CODE:
        return { kind: "consoleAddressMismatch", console }
      case TRUST_SET_ASIDE_CODE:
        return { kind: "trustSetAside", console }
      case POLICY_INVALID_CODE:
        return { kind: "policyInvalid" }
      case ENROLMENT_UNAVAILABLE_CODE:
        return { kind: "enrolmentUnavailable" }
      default:
        return undefined
    }
  }

  function cause(code: string, enrolment: Enrolment | undefined): Cause {
    const console = consoleOf(enrolment)
    if (code === "console_unavailable") return { kind: "unreachable", console }
    if (UNUSABLE_CODES.includes(code)) return { kind: "unusable" }
    if (code === REVOKED_CODE) return { kind: "revoked", console }
    const named = namedCause(code, console)
    if (named) return named
    if (OTHER_CONSOLE_CODES.includes(code)) return { kind: "otherConsole", enrolledWith: console, confirmed: true }
    const unverified = code === UNVERIFIED_CODE
    if (!unverified && !NOT_ENROLLED_CODES.includes(code)) return { kind: "engine" }
    const found = enrolment ? fromState(enrolment, unverified) : undefined
    if (found) return found
    if (unverified) return { kind: "otherConsole", confirmed: false }
    return console ? { kind: "notEnrolled", console } : { kind: "noConsole" }
  }

  function enrolLine(console: string): string {
    return `Run ${ENROL} and enter ${console} with the enrolment token, or paste the enrolment link.`
  }

  function noConsole(build: ReleasePolicy.Build): View {
    if (build === "development") {
      return {
        title: "No admin console is configured for this development build, so Ellmgate cannot start.",
        lines: [
          "To run against a local admin console:",
          '1. Start it: cd packages/admin-console && bun run dev (see DEVELOPMENT.md, "Running the Admin Console").',
          "2. Create an enrolment token in the admin console.",
          `3. ${enrolLine(LOCAL_CONSOLE)}`,
        ],
        actions: ["enrol", "retry", "showLog"],
      }
    }
    return {
      title: "This device is not enrolled with an admin console, so Ellmgate cannot start.",
      lines: [
        "Ask IT for an enrolment link, or for the admin console address and an enrolment token.",
        `Then run ${ENROL}.`,
      ],
      actions: ["enrol", "retry", "showLog"],
    }
  }

  function notEnrolled(build: ReleasePolicy.Build, console: string): View {
    const token =
      build === "development"
        ? "Create an enrolment token in that admin console."
        : "Ask IT for an enrolment token or link."
    return {
      title: `This device is not enrolled with the admin console at ${console}, so Ellmgate cannot start.`,
      lines: [token, enrolLine(console)],
      actions: ["enrol", "retry", "showLog"],
    }
  }

  function otherConsoleSummary(enrolledWith: string | undefined, confirmed: boolean): string {
    const named = enrolledWith ? ` (${enrolledWith})` : ""
    if (confirmed) {
      return `This device is enrolled with a different admin console${named} from the one Ellmgate is using now, so its signed settings are refused.`
    }
    return `The admin console's sign-in settings do not match this device's enrolment${named}. This usually means the device is enrolled with a different admin console, or the admin console was reset or replaced.`
  }

  function moveSteps(title: string): View {
    return {
      title,
      lines: [
        "To move this device to the admin console you want:",
        `1. Check the current enrolment: ${STATUS}.`,
        `2. Remove it: ${UNENROL} (a device-wide enrolment needs ellmgate-engine unenroll --machine --yes from an administrator shell).`,
        `3. Enrol again with a token from the new admin console: ${ENROL}.`,
      ],
      actions: ["enrolmentStatus", "unenrol", "enrol", "retry"],
    }
  }

  function otherConsole(enrolledWith: string | undefined, confirmed: boolean): View {
    return moveSteps(otherConsoleSummary(enrolledWith, confirmed))
  }

  function at(console: string | undefined): string {
    return console ? ` at ${console}` : ""
  }

  function enrolledElsewhere(inUse: string | undefined): View {
    return moveSteps(
      `This device is enrolled with a different admin console from the one Ellmgate is set to use now${at(inUse)}, so Ellmgate cannot start.`,
    )
  }

  function consoleAddressMismatch(build: ReleasePolicy.Build, console: string | undefined): View {
    const setting = "The admin console's public address setting does not match the address this device uses."
    const next =
      build === "development"
        ? `${setting} Set the admin console's public address to that address; enrolling this device again does not help.`
        : `${setting} Ask IT to correct it; enrolling this device again does not help.`
    return {
      title: `The admin console${at(console)} signed sign-in settings that name a different admin console address, so Ellmgate cannot start.`,
      lines: [next],
      actions: ["retry", "showLog"],
    }
  }

  function trustSetAside(build: ReleasePolicy.Build, console: string | undefined): View {
    const token =
      build === "development"
        ? "Create an enrolment token in that admin console."
        : "Ask IT for an enrolment token or link."
    return {
      title: `This device's local trust data could not be opened and was set aside, so Ellmgate no longer trusts the admin console${at(console)} and cannot start.`,
      lines: [
        "Enrol this device with the admin console again.",
        token,
        enrolLine(console ?? "the admin console address"),
      ],
      actions: ["enrol", "retry", "showLog"],
    }
  }

  function revoked(build: ReleasePolicy.Build, console: string | undefined): View {
    const named = console ? ` (${console})` : ""
    const token =
      build === "development"
        ? "Create a new enrolment token in the admin console."
        : "Ask IT for a new enrolment token or link."
    return {
      title: `This device's enrolment${named} was revoked, so Ellmgate cannot start.`,
      lines: [`Remove the old enrolment with ${UNENROL}.`, token, enrolLine(console ?? "the admin console address")],
      actions: ["unenrol", "enrol", "retry"],
    }
  }

  function unreachable(build: ReleasePolicy.Build, console: string | undefined): View {
    const title = console
      ? `The admin console at ${console} could not be reached, so Ellmgate cannot start.`
      : "The admin console could not be reached, so Ellmgate cannot start."
    const next =
      build === "development"
        ? "Check that it is running (cd packages/admin-console && bun run dev) and that this device is enrolled with it."
        : "Check your network connection, or ask IT whether the admin console is available."
    return { title, lines: [next], actions: ["retry", "enrolmentStatus", "showLog"] }
  }

  function forCause(found: Cause, build: ReleasePolicy.Build): View {
    switch (found.kind) {
      case "noConsole":
        return noConsole(build)
      case "notEnrolled":
        return notEnrolled(build, found.console)
      case "otherConsole":
        return otherConsole(found.enrolledWith, found.confirmed)
      case "enrolledElsewhere":
        return enrolledElsewhere(found.inUse)
      case "consoleAddressMismatch":
        return consoleAddressMismatch(build, found.console)
      case "trustSetAside":
        return trustSetAside(build, found.console)
      case "policyInvalid":
        return {
          title: "The machine enrolment policy on this device cannot be used, so Ellmgate cannot start.",
          lines: ["Ask IT to repair it."],
          actions: ["retry", "showLog"],
        }
      case "enrolmentUnavailable":
        return {
          title: "Ellmgate could not read this device's enrolment, so it cannot start.",
          lines: ["Unlock the operating-system credential store if it is locked, then choose Try again."],
          actions: ["retry", "showLog"],
        }
      case "revoked":
        return revoked(build, found.console)
      case "unreachable":
        return unreachable(build, found.console)
      case "unusable":
        return {
          title: "The admin console's sign-in settings cannot be used on this device, so Ellmgate cannot start.",
          lines: ["Ask IT."],
          actions: ["retry", "showLog"],
        }
      case "engine":
        return {
          title: "The local Ellmgate engine could not provide the sign-in settings.",
          lines: ["Try again. If this keeps happening, reload the window and check the Ellmgate log."],
          actions: ["retry", "showLog"],
        }
    }
  }

  function engineFailure(build: ReleasePolicy.Build, reason: string): View {
    const next =
      build === "development"
        ? "The engine's reason is below. Fix it, then try again; the Ellmgate log has the same text."
        : "The reason is below. Try again; if this keeps happening, ask IT and share the Ellmgate log."
    return {
      title: "The Ellmgate engine could not start.",
      lines: [next],
      detail: reason,
      actions: ["retry", "showLog"],
    }
  }

  export function view(problem: Problem, build: ReleasePolicy.Build): View {
    if (problem.kind === "engine") return engineFailure(build, problem.reason)
    if (problem.kind === "activation") {
      return {
        title: "Ellmgate could not finish starting.",
        lines: ["Try again. If this keeps happening, reload the window and check the Ellmgate log."],
        actions: ["retry", "showLog"],
      }
    }
    return forCause(cause(problem.code, problem.enrolment), build)
  }

  export function logLine(problem: Problem): string {
    if (problem.kind === "engine") return `The Ellmgate engine could not start: ${problem.reason}`
    if (problem.kind === "activation") return "Ellmgate could not finish starting"
    const state = problem.enrolment ? `, enrolment ${problem.enrolment.state}` : ""
    return `The sign-in settings are not available (${problem.code}${state})`
  }

  const ELLIPSIS = "…"

  function head(text: string, limit: number): string {
    return text.length <= limit ? text : `${text.slice(0, limit - ELLIPSIS.length)}${ELLIPSIS}`
  }

  function tail(text: string, limit: number): string {
    return text.length <= limit ? text : `${ELLIPSIS}${text.slice(text.length - limit + ELLIPSIS.length)}`
  }

  export function message(view: View): BootProblem {
    const detail = view.detail?.trim()
    return {
      title: head(view.title, BOOT_PROBLEM_LIMITS.title),
      lines: view.lines.slice(0, BOOT_PROBLEM_LIMITS.lines).map((line) => head(line, BOOT_PROBLEM_LIMITS.line)),
      ...(detail ? { detail: tail(detail, BOOT_PROBLEM_LIMITS.detail) } : {}),
      actions: view.actions.slice(0, BOOT_PROBLEM_LIMITS.actions),
    }
  }
}
