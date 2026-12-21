import { describe, expect, it } from "bun:test"
import { EngineProvision } from "@vindcom/platform-core/enrollment/engine-provision"
import {
  desktopClientHeader,
  desktopEngineTarget,
  provisionBlockedLine,
  provisionFailure,
  provisionFailureKey,
  provisionMessageKey,
  sessionEndOutcomeCode,
  signInFailureCode,
  signInFailureMessage,
  signInPrompt,
} from "../src/enterprise-provision"
import { basicCredential } from "../src/host/sidecar-auth"
import { messages } from "../src/l10n/messages/en"
import { refreshManagedLogLevel } from "../src/managed-log-level"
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

describe("provisionFailure", () => {
  const answer = (code: string, consoleHost?: string) => ({
    status: 409,
    body: { error: { code, message: "x", status: 409, ...(consoleHost ? { details: { consoleHost } } : {}) } },
  })

  it("names the console when the device is enrolled with a different deployment", () => {
    const blocked = EngineProvision.verdict(answer("deployment_mismatch", "localhost:5000"))
    if (blocked.kind !== "blocked") throw new Error("expected a blocked verdict")
    const failure = provisionFailure(blocked, answer("deployment_mismatch", "localhost:5000"))
    expect(failure).toEqual({ key: "desktop.provision.error.other_deployment_at", params: { host: "localhost:5000" } })
    expect(messages[failure.key]).toContain("{{host}}")
  })

  it.each([
    ["device_not_recognised", "desktop.provision.error.device_not_recognised_at"],
    ["config_unverified", "desktop.provision.error.config_unverified_at"],
    ["enrollment_revoked", "desktop.provision.error.revoked_at"],
  ] as const)("maps %s with its console to %s", (code, key) => {
    const blocked = EngineProvision.verdict(answer(code, "console.example.com"))
    if (blocked.kind !== "blocked") throw new Error("expected a blocked verdict")
    expect(provisionFailure(blocked, null)).toEqual({ key, params: { host: "console.example.com" } })
    expect(key in messages).toBe(true)
  })

  it("falls back to the fixed message without a console, and only to the generic one for unknown codes", () => {
    expect(provisionFailure({ reason: "other_deployment" }, null)).toEqual({
      key: "desktop.provision.error.other_deployment",
    })
    expect(provisionFailure({ reason: "generic", consoleHost: "console.example.com" }, null)).toEqual({
      key: "desktop.provision.error.generic",
    })
    const unknown = EngineProvision.verdict(answer("something_new", "console.example.com"))
    expect(unknown).toEqual({ kind: "blocked", reason: "generic", consoleHost: "console.example.com" })
  })

  it("explains an unrecognised device at sign-in", () => {
    expect(signInFailureCode("device_not_recognised")).toBe("device_not_recognised")
    expect(signInFailureMessage("device_not_recognised")).toContain("re-enrol it for this organisation")
  })
})

describe("desktopEngineTarget", () => {
  it("rejects provisioning and log-level redirects without sending another request", async () => {
    const seen: Array<{ method: string; authorization: string | null }> = []
    let destinationRequests = 0
    const destination = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        destinationRequests++
        return Response.json({ data: { logging: { level: "debug" } } })
      },
    })
    const sidecar = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        seen.push({ method: request.method, authorization: request.headers.get("Authorization") })
        return Response.redirect(destination.url, 307)
      },
    })
    try {
      const engine = desktopEngineTarget(
        globalThis.fetch,
        { url: sidecar.url.href, password: "fixture" },
        "0.1.0",
        true,
      )
      expect(await EngineProvision.request(engine.fetch, engine.endpoint)).toBeNull()
      let applied = false
      expect(
        await refreshManagedLogLevel(engine.fetch, engine.endpoint, () => {
          applied = true
        }),
      ).toEqual({ kind: "unavailable" })
      expect(applied).toBe(false)
      expect(seen).toEqual([
        { method: "POST", authorization: basicCredential("fixture") },
        { method: "GET", authorization: basicCredential("fixture") },
      ])
      expect(destinationRequests).toBe(0)
    } finally {
      sidecar.stop(true)
      destination.stop(true)
    }
  })
})

describe("desktop provisioning transport", () => {
  const readyBody = {
    data: { licenseBlockedReason: null, approvedModelCount: 1, enabledProviderCount: 1, cached: false },
  }

  function nativeHttpPlugin(): typeof globalThis.fetch {
    const plugin = async (input: RequestInfo | URL, init?: RequestInit & Record<string, unknown>) => {
      if (init && "danger" in init) throw "dangerous settings require the dangerous-settings feature flag"
      const { proxy: _proxy, maxRedirections: _limit, ...standard } = init ?? {}
      return globalThis.fetch(input, standard)
    }
    return Object.assign(plugin, { preconnect: globalThis.fetch.preconnect })
  }

  it("reaches the engine through a native HTTP plugin built without dangerous settings", async () => {
    const seen: string[] = []
    const engineServer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        seen.push(`${request.method} ${new URL(request.url).pathname}`)
        return Response.json(readyBody)
      },
    })
    try {
      const engine = desktopEngineTarget(
        nativeHttpPlugin(),
        { url: engineServer.url.href.replace(/\/$/, ""), password: "fixture" },
        "0.1.0",
        true,
      )
      const outcome = await EngineProvision.attempt(engine.fetch, engine.endpoint)
      expect(outcome.failure).toBeNull()
      expect(EngineProvision.verdict(outcome.answer)).toEqual({ kind: "ready", cached: false })
      expect(seen).toEqual([`POST ${EngineProvision.PATHS.applyProvisioning}`])
    } finally {
      engineServer.stop(true)
    }
  })

  it("logs a guard refusal by kind, never by URL or credential", async () => {
    const engine = desktopEngineTarget(
      nativeHttpPlugin(),
      { url: "http://127.0.0.1:4096", password: "fixture" },
      "0.1.0",
      false,
    )
    const outcome = await EngineProvision.attempt(engine.fetch, engine.endpoint)
    expect(outcome.failure).toEqual({
      kind: "guard_refused",
      errorName: "EngineRequestRefused",
      status: null,
      code: null,
    })
    expect(EngineProvision.verdict(outcome.answer)).toEqual({ kind: "blocked", reason: "generic" })
    const line = provisionBlockedLine("generic", outcome.failure)
    expect(line).toBe(
      "syncAndStartServices: engine provisioning blocked: reason=generic cause=guard_refused (EngineRequestRefused)",
    )
    expect(line).not.toContain("127.0.0.1")
    expect(line).not.toContain("fixture")
  })

  it("names the reason alone when the engine refused with a mapped code", () => {
    expect(provisionBlockedLine("unauthenticated", null)).toBe(
      "syncAndStartServices: engine provisioning blocked: reason=unauthenticated",
    )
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
