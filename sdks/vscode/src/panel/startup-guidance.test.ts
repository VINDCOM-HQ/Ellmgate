import { describe, expect, it } from "bun:test"
import { EngineSignInSettings } from "@vindcom/platform-core/auth/engine-sign-in-settings"
import openapi from "../../../../packages/sdk/openapi.v1.json"
import { BOOT_PROBLEM_LIMITS, parseHostMessage } from "./protocol"
import { StartupGuidance } from "./startup-guidance"

const CONSOLE = "http://127.0.0.1:5000"

type Enrolment = Extract<StartupGuidance.Problem, { kind: "settings" }>["enrolment"]

function settings(code: string, enrolment?: Enrolment): StartupGuidance.Problem {
  return enrolment ? { kind: "settings" as const, code, enrolment } : { kind: "settings" as const, code }
}

function text(view: StartupGuidance.View): string {
  return [view.title, ...view.lines, view.detail ?? ""].join("\n")
}

describe("startup guidance for an engine that cannot start", () => {
  it("shows the engine's own reason and offers a retry and the log", () => {
    const reason = "The Ellmgate engine did not start within 120 s. The engine printed nothing."
    const view = StartupGuidance.view({ kind: "engine", reason }, "development")
    expect(view.title).toBe("The Ellmgate engine could not start.")
    expect(view.detail).toBe(reason)
    expect(view.actions).toEqual(["retry", "showLog"])
  })

  it("tells a release user to ask IT and share the log", () => {
    const view = StartupGuidance.view({ kind: "engine", reason: "x" }, "release")
    expect(text(view)).toContain("ask IT and share the Ellmgate log")
  })

  it("logs the engine's reason in full", () => {
    expect(StartupGuidance.logLine({ kind: "engine", reason: "exit code 3" })).toBe(
      "The Ellmgate engine could not start: exit code 3",
    )
  })
})

describe("startup guidance for sign-in settings refusals, worded like the TUI", () => {
  it("explains a development device with no console and how to enrol it from an administrator shell", () => {
    const view = StartupGuidance.view(settings("enrolled_device_required"), "development")
    expect(view.title).toBe("No admin console is configured for this development build, so Ellmgate cannot start.")
    expect(text(view)).toContain("cd packages/admin-console && bun run dev")
    expect(text(view)).toContain(
      `From an administrator shell, enrol this device: bun run --cwd packages/ellmgate-tui dev -- enroll ${CONSOLE} --token-stdin`,
    )
    expect(view.actions).toEqual(["retry", "showLog"])
  })

  it("sends a release user with no console to their IT administrator", () => {
    const view = StartupGuidance.view(settings("enrolled_device_required"), "release")
    expect(view.title).toBe("This device is not enrolled with an admin console, so Ellmgate cannot start.")
    expect(text(view)).not.toContain("bun run")
    expect(view.lines).toEqual([
      "Enrolment needs administrator rights. Ask your IT administrator to enrol this device.",
    ])
    expect(view.actions).toEqual(["retry", "showLog"])
  })

  it("names the console a not-enrolled device was pointed at", () => {
    const view = StartupGuidance.view(
      settings("enrolled_device_required", { state: "unenrolled", consoleUrl: "https://console.example.com" }),
      "release",
    )
    expect(view.title).toBe(
      "This device is not enrolled with the admin console at https://console.example.com, so Ellmgate cannot start.",
    )
    expect(view.lines).toEqual([
      "Enrolment needs administrator rights. Ask your IT administrator to enrol this device with the admin console at https://console.example.com.",
    ])
  })

  it("treats a mismatched enrolment as another console and offers only the status", () => {
    const view = StartupGuidance.view(
      settings("enrolled_device_required", { state: "mismatch", consoleUrl: "https://old.example.com" }),
      "development",
    )
    expect(view.title).toContain("enrolled with a different admin console (https://old.example.com)")
    expect(text(view)).toContain("Only your IT administrator can move this device to a different admin console.")
    expect(view.actions).toEqual(["enrolmentStatus", "retry"])
  })

  it("explains unverified settings on an enrolled device as a reset or replaced console", () => {
    const view = StartupGuidance.view(settings("sign_in_settings_unverified", { state: "enrolled" }), "release")
    expect(view.title).toContain("was reset or replaced")
  })

  it("explains a revoked enrolment", () => {
    const view = StartupGuidance.view(settings("enrollment_revoked"), "release")
    expect(view.title).toBe("This device's enrolment was revoked, so Ellmgate cannot start.")
    expect(view.lines).toEqual(["Ask your IT administrator to enrol this device again."])
    expect(view.actions).toEqual(["enrolmentStatus", "retry"])
  })

  it("explains an unreachable console for each build", () => {
    const development = StartupGuidance.view(settings("console_unavailable"), "development")
    const release = StartupGuidance.view(settings("console_unavailable"), "release")
    expect(development.title).toBe("The admin console could not be reached, so Ellmgate cannot start.")
    expect(text(development)).toContain("bun run dev")
    expect(text(release)).toContain("Check your network connection")
  })

  it("treats settings the extension refuses as unusable on this device", () => {
    const view = StartupGuidance.view(settings("settings_refused"), "release")
    expect(view.title).toContain("cannot be used on this device")
  })

  it("falls back to the engine cause for an unknown code", () => {
    const view = StartupGuidance.view(settings("unexpected_reply"), "release")
    expect(view.title).toBe("The local Ellmgate engine could not provide the sign-in settings.")
  })

  it("asks for the enrolment status only for enrolment-related codes", () => {
    expect(StartupGuidance.needsEnrolmentStatus("enrolled_device_required")).toBe(true)
    expect(StartupGuidance.needsEnrolmentStatus("console_mismatch")).toBe(true)
    expect(StartupGuidance.needsEnrolmentStatus("console_unavailable")).toBe(false)
  })

  it("logs the refusal code and enrolment state", () => {
    expect(StartupGuidance.logLine(settings("enrolled_device_required", { state: "unenrolled" }))).toBe(
      "The sign-in settings are not available (enrolled_device_required, enrolment unenrolled)",
    )
  })
})

describe("startup guidance for the enrolment and trust refusals, worded like the TUI", () => {
  const console = "http://127.0.0.1:5000"

  it("gives the move steps when the device is enrolled with another console than the one in use", () => {
    for (const build of ["development", "release"] as const) {
      const view = StartupGuidance.view(
        settings("enrolled_console_mismatch", { state: "mismatch", consoleUrl: console }),
        build,
      )
      expect(view.title).toBe(
        `This device is enrolled with a different admin console from the one Ellmgate is set to use now at ${console}, so Ellmgate cannot start.`,
      )
      expect(text(view)).toContain('"Ellmgate: Enrolment Status"')
      expect(text(view)).not.toContain("Unenrol Device")
      expect(view.actions).toEqual(["enrolmentStatus", "retry"])
    }
  })

  it("never advises enrolling again when the signed settings name another console address", () => {
    for (const build of ["development", "release"] as const) {
      const view = StartupGuidance.view(settings("console_mismatch", { state: "enrolled", consoleUrl: console }), build)
      expect(view.title).toBe(
        `The admin console at ${console} signed sign-in settings that name a different admin console address, so Ellmgate cannot start.`,
      )
      expect(text(view)).toContain("public address")
      expect(text(view)).toContain("does not help")
      expect(text(view)).not.toContain("Enrol Device")
      expect(text(view)).not.toContain("Unenrol")
      expect(view.actions).toEqual(["retry", "showLog"])
    }
    expect(text(StartupGuidance.view(settings("console_mismatch"), "release"))).toContain("Ask IT to correct it")
  })

  it("keeps the move steps for deployment and fingerprint mismatches", () => {
    for (const code of ["deployment_mismatch", "fingerprint_mismatch"]) {
      const view = StartupGuidance.view(settings(code), "release")
      expect(view.title).toContain("enrolled with a different admin console")
      expect(view.actions).toEqual(["enrolmentStatus", "retry"])
    }
  })

  it("asks the IT administrator to enrol again when the trust store was set aside", () => {
    const view = StartupGuidance.view(
      settings("trust_store_set_aside", { state: "unenrolled", consoleUrl: console }),
      "release",
    )
    expect(view.title).toContain("was set aside")
    expect(view.title).toContain(`no longer trusts the admin console at ${console}`)
    expect(text(view)).not.toContain("not enrolled")
    expect(view.lines).toEqual(["Ask your IT administrator to enrol this device with the admin console again."])
    expect(view.actions).toEqual(["retry", "showLog"])
    expect(text(StartupGuidance.view(settings("trust_store_set_aside"), "development"))).toContain(
      "enroll <console-url> --token-stdin",
    )
  })

  it("explains an unusable machine policy or an unreadable enrolment without enrol advice", () => {
    const policy = StartupGuidance.view(settings("machine_policy_invalid"), "release")
    const unreadable = StartupGuidance.view(settings("enrollment_state_unavailable"), "release")
    for (const build of ["development", "release"] as const) {
      for (const code of ["machine_policy_invalid", "enrollment_state_unavailable"]) {
        const view = StartupGuidance.view(settings(code), build)
        expect(text(view).toLowerCase()).not.toContain("enrol device")
        expect(view.actions).toEqual(["retry", "showLog"])
      }
    }
    expect(text(policy)).toContain("Ask IT to repair it")
    expect(text(unreadable)).toContain("credential store")
    expect(unreadable.actions[0]).toBe("retry")
  })

  it("reads the enrolment status for every refusal that names a console", () => {
    for (const code of ["enrolled_console_mismatch", "console_mismatch", "trust_store_set_aside"]) {
      expect(StartupGuidance.needsEnrolmentStatus(code)).toBe(true)
    }
    expect(StartupGuidance.needsEnrolmentStatus("machine_policy_invalid")).toBe(false)
    expect(StartupGuidance.needsEnrolmentStatus("enrollment_state_unavailable")).toBe(false)
  })

  it("parses every refusal code the engine documents for the sign-in settings route", () => {
    const documented = openapi.paths["/api/v1/sign-in/settings"].get["x-ellmgate-error-codes"]
    expect([...EngineSignInSettings.ErrorCode.options].sort()).toEqual([...documented].sort())
  })
})

describe("startup guidance never offers to enrol or unenrol", () => {
  it("offers no enrol or unenrol step or button for any cause in any build", () => {
    const codes = [
      "enrolled_device_required",
      "console_not_configured",
      "deployment_mismatch",
      "fingerprint_mismatch",
      "enrolled_console_mismatch",
      "console_mismatch",
      "trust_store_set_aside",
      "machine_policy_invalid",
      "enrollment_state_unavailable",
      "sign_in_settings_unverified",
      "enrollment_revoked",
      "console_unavailable",
      "settings_refused",
    ]
    for (const build of ["development", "release"] as const) {
      for (const code of codes) {
        const view = StartupGuidance.view(settings(code, { state: "unenrolled", consoleUrl: CONSOLE }), build)
        expect(text(view)).not.toContain("Enrol Device")
        expect(text(view)).not.toContain("Unenrol Device")
        expect(view.actions.every((action) => ["retry", "enrolmentStatus", "showLog"].includes(action))).toBe(true)
      }
    }
  })
})

describe("the startup problem message", () => {
  it("parses as a host message for every cause", () => {
    const problems: StartupGuidance.Problem[] = [
      { kind: "engine", reason: "boom" },
      { kind: "activation" },
      settings("enrolled_device_required"),
      settings("console_mismatch"),
      settings("enrollment_revoked"),
      settings("console_unavailable"),
      settings("console_misconfigured"),
      settings("engine_unreachable"),
      settings("enrolled_console_mismatch"),
      settings("trust_store_set_aside"),
      settings("machine_policy_invalid"),
      settings("enrollment_state_unavailable"),
    ]
    for (const build of ["development", "release"] as const) {
      for (const problem of problems) {
        const message = { type: "boot.problem", problem: StartupGuidance.message(StartupGuidance.view(problem, build)) }
        expect(parseHostMessage(message)?.type).toBe("boot.problem")
      }
    }
  })

  it("keeps the end of a long engine output and shortens a long console address", () => {
    const reason = `${"a".repeat(BOOT_PROBLEM_LIMITS.detail)}LAST LINE`
    const engine = StartupGuidance.message(StartupGuidance.view({ kind: "engine", reason }, "development"))
    expect(engine.detail?.length).toBe(BOOT_PROBLEM_LIMITS.detail)
    expect(engine.detail?.endsWith("LAST LINE")).toBe(true)
    const long = `https://${"c".repeat(2000)}.example.com`
    const view = StartupGuidance.view(
      settings("console_unavailable", { state: "enrolled", consoleUrl: long }),
      "release",
    )
    const message = StartupGuidance.message(view)
    expect(message.title.length).toBe(BOOT_PROBLEM_LIMITS.title)
    expect(parseHostMessage({ type: "boot.problem", problem: message })?.type).toBe("boot.problem")
  })
})
