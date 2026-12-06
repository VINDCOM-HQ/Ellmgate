import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"
import { EngineSignInSettings } from "./engine-sign-in-settings"

const fixture = JSON.parse(
  readFileSync(path.join(import.meta.dir, "../../test/fixtures/auth/sign-in-settings.json"), "utf-8"),
) as { valid: { document: unknown }[] }

const google = fixture.valid[2]?.document

function reply(status: number, body: unknown): EngineSignInSettings.Transport {
  return async () => ({ status, body: typeof body === "string" ? body : JSON.stringify(body) })
}

function refusal(code: string, status: number) {
  return { error: { code, message: "x", status } }
}

describe("EngineSignInSettings.fetch", () => {
  it("asks the engine for its verified settings and returns them from the v1 data envelope", async () => {
    const requests: EngineSignInSettings.Request[] = []
    const result = await EngineSignInSettings.fetch(
      async (request) => {
        requests.push(request)
        return { status: 200, body: JSON.stringify({ data: google }) }
      },
      { allowLoopbackHttp: false },
    )
    expect(requests).toEqual([{ operationId: "getSignInSettings", method: "GET", path: "/api/v1/sign-in/settings" }])
    expect(result).toEqual({ ok: true, value: google as never })
  })

  it("refuses a 200 that is not a well-formed settings document", async () => {
    for (const body of ["not json", { data: { ...(google as object), issuer: "http://accounts.google.com" } }]) {
      expect(await EngineSignInSettings.fetch(reply(200, body), { allowLoopbackHttp: false })).toEqual({
        ok: false,
        code: "unexpected_reply",
      })
    }
  })

  it("refuses a settings document outside the v1 data envelope", async () => {
    for (const body of [google, { data: google, extra: true }]) {
      expect(await EngineSignInSettings.fetch(reply(200, body), { allowLoopbackHttp: false })).toEqual({
        ok: false,
        code: "unexpected_reply",
      })
    }
  })

  it("passes on the engine's typed refusal", async () => {
    for (const [code, status] of [
      ["enrolled_device_required", 403],
      ["console_unavailable", 503],
      ["sign_in_settings_unverified", 502],
      ["console_mismatch", 409],
      ["trust_store_set_aside", 403],
      ["enrolled_console_mismatch", 409],
      ["machine_policy_invalid", 409],
      ["enrollment_state_unavailable", 503],
    ] as const) {
      expect(
        await EngineSignInSettings.fetch(reply(status, refusal(code, status)), { allowLoopbackHttp: false }),
      ).toEqual({
        ok: false,
        code,
      })
    }
  })

  it("reports an unreachable engine", async () => {
    const failing: EngineSignInSettings.Transport = async () => {
      throw new Error("down")
    }
    expect(await EngineSignInSettings.fetch(failing, { allowLoopbackHttp: false })).toEqual({
      ok: false,
      code: "engine_unreachable",
    })
  })
})
