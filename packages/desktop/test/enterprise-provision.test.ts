import { describe, expect, it } from "bun:test"
import { EngineProvision } from "@vindcom/platform-core/enrollment/engine-provision"
import {
  desktopClientHeader,
  engineAuthorization,
  provisionFailureKey,
  provisionMessageKey,
  sessionEndOutcomeCode,
  signInFailureCode,
  signInFailureMessage,
  signInPrompt,
} from "../src/enterprise-provision"
import { messages } from "../src/l10n/messages/en"
import { dict as appEn } from "../ui/src/i18n/en"

describe("provisionMessageKey", () => {
  it("has a fixed Desktop message for every reason the engine can block provisioning", () => {
    const missing = EngineProvision.BlockReason.options.filter((reason) => !(provisionMessageKey(reason) in messages))
    expect(missing).toEqual([])
  })
})

describe("provisionFailureKey", () => {
  it("says the organisation's policy needs a newer Ellmgate when provisioning answers engine_update_required", () => {
    const answer = {
      status: 409,
      body: { error: { code: "engine_update_required", message: "Update Ellmgate on this device", status: 409 } },
    }
    expect(provisionFailureKey("update_required", answer)).toBe("update.required.body")
    expect(appEn["update.required.body"]).toBe(
      "Your organisation's policy needs a newer version of Ellmgate. Ask your IT team to update it.",
    )
  })

  it("keeps the fixed message of every other block reason", () => {
    const answer = { status: 409, body: { error: { code: "client_api_unsupported", message: "x", status: 409 } } }
    expect(provisionFailureKey("update_required", answer)).toBe("desktop.provision.error.update_required")
    expect(provisionFailureKey("generic", null)).toBe("desktop.provision.error.generic")
  })
})

describe("engineAuthorization", () => {
  it("authenticates to the sidecar with its per-launch password only when one exists", () => {
    expect(engineAuthorization("pw")).toEqual({ Authorization: `Basic ${btoa("ellmgate:pw")}` })
    expect(engineAuthorization(null)).toEqual({})
  })
})

describe("engine client header", () => {
  it("names the Desktop and the API revision", () => {
    expect(desktopClientHeader("0.1.0")).toBe("desktop/0.1.0; api=1; rev=1")
    expect(() => desktopClientHeader("0.1.0; api=9")).toThrow()
  })
})

describe("signInPrompt", () => {
  it("asks for a fresh sign-in only after the engine required re-authentication", () => {
    expect(signInPrompt(false)).toBe("standard")
    expect(signInPrompt(true)).toBe("fresh")
  })
})

describe("signInFailureCode", () => {
  it("reads only the typed failure codes the desktop shell sends", () => {
    expect(signInFailureCode("enrollment_revoked")).toBe("enrollment_revoked")
    expect(signInFailureCode("sign_in_rejected")).toBe("sign_in_rejected")
    expect(signInFailureCode("invalid_credentials")).toBe("unknown")
    expect(signInFailureCode("Token exchange failed (400): raw idp body")).toBe("unknown")
    expect(signInFailureCode(new Error("enrollment_revoked"))).toBe("unknown")
    expect(signInFailureCode(null)).toBe("unknown")
  })
})

describe("signInFailureMessage", () => {
  it("gives every failure a fixed message that never echoes the cause", () => {
    expect(signInFailureMessage("sign_in_rejected")).toBe(
      "Your organisation's sign-in provider did not accept this sign-in. Try again.",
    )
    expect(signInFailureMessage("cancelled")).toBe("Sign-in was cancelled or did not finish. Try again.")
    expect(signInFailureMessage("unknown")).toBe("Sign-in could not be completed. Try again.")
    expect(signInFailureMessage("identity_changed")).toContain("Restart Ellmgate")
  })
})

describe("sessionEndOutcomeCode", () => {
  it("treats an identity provider refusal like an expired session for the re-authentication prompt", () => {
    expect(sessionEndOutcomeCode("reauthentication_required")).toBe("reauthentication_required")
    expect(sessionEndOutcomeCode("session_expired")).toBe("session_expired")
    expect(sessionEndOutcomeCode("idp_refused")).toBe("session_expired")
  })
})

describe("console refusal messages", () => {
  it("names a misconfigured console instead of blaming the signing key", () => {
    expect(signInFailureCode("console_misconfigured")).toBe("console_misconfigured")
    expect(signInFailureMessage("console_misconfigured")).not.toContain("signing key")
    expect(signInFailureMessage("console_misconfigured")).toContain("admin console address")
  })

  it("gives each distinct console refusal its own message", () => {
    const codes = [
      "untrusted_console",
      "console_misconfigured",
      "insecure_console",
      "console_mismatch",
      "console_invalid_response",
    ] as const
    for (const code of codes) expect(signInFailureCode(code)).toBe(code)
    expect(new Set(codes.map(signInFailureMessage)).size).toBe(codes.length)
  })
})
