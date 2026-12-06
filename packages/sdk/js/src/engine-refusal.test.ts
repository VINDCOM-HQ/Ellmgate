import { describe, expect, it } from "bun:test"
import { z } from "zod"
import { connectEngine } from "./engine-client.js"
import {
  UNEXPECTED_REPLY_TEXT,
  UPDATE_ELLMGATE_TEXT,
  UPDATE_EXTENSION_TEXT,
  checkEngineCompatibility,
  compatibilityOf,
  engineRefusalOf,
  renderEngineRefusal,
} from "./engine-refusal.js"
import { POLICY_REFUSAL_TEXT } from "./refusal-text.js"
import { createFakeEngine } from "./testing/fake-engine.js"
import { loadRecordedExchanges, recordedExchange } from "./testing/recorded-exchanges.js"

const refusedExchanges = loadRecordedExchanges().filter((entry) => entry.response.status >= 400)

describe("engineRefusalOf", () => {
  it("reads every recorded refusal", () => {
    expect(refusedExchanges.length).toBeGreaterThan(10)
    for (const entry of refusedExchanges) {
      const refusal = engineRefusalOf(entry.response.body, entry.response.status)
      expect({ name: entry.name, code: refusal.code }).not.toEqual({ name: entry.name, code: "unexpected_reply" })
      expect(refusal.status).toBe(entry.response.status)
      expect(renderEngineRefusal(refusal).length).toBeGreaterThan(0)
    }
  })

  it("marks both handshake refusals as needing an update, with fixed text", () => {
    const tooNew = recordedExchange("getSystemVersion", "client-api-unsupported")
    const tooOld = recordedExchange("getSystemVersion", "client-too-new")
    const unsupported = engineRefusalOf(tooNew.response.body, 409)
    const update = engineRefusalOf(tooOld.response.body, 409)
    expect(unsupported).toEqual({
      code: "client_api_unsupported",
      status: 409,
      message: UPDATE_EXTENSION_TEXT,
      updateRequired: true,
    })
    expect(update).toEqual({
      code: "engine_update_required",
      status: 409,
      message: UPDATE_ELLMGATE_TEXT,
      updateRequired: true,
    })
    expect(renderEngineRefusal(unsupported)).toBe("Update the Ellmgate extension")
    expect(renderEngineRefusal(update)).toBe("Update Ellmgate on this device")
  })

  it("never shows engine text in place of the fixed handshake text", () => {
    const body = { error: { code: "engine_update_required", message: "<script>", status: 409 } }
    expect(renderEngineRefusal(engineRefusalOf(body, 409))).toBe(UPDATE_ELLMGATE_TEXT)
  })

  it("keeps retryAfterSeconds and details", () => {
    const body = {
      error: {
        code: "turn_in_progress",
        message: "busy",
        status: 409,
        retryAfterSeconds: 3,
        details: { sessionId: "s" },
      },
    }
    expect(engineRefusalOf(body, 409)).toEqual({
      code: "turn_in_progress",
      status: 409,
      message: "busy",
      updateRequired: false,
      retryAfterSeconds: 3,
      details: { sessionId: "s" },
    })
  })

  it("treats anything but the one envelope as an unexpected reply", () => {
    const cases: Array<[unknown, number]> = [
      [{ name: "NotFoundError", data: { message: "x" } }, 404],
      [{ code: "not_found", message: "x" }, 404],
      [{ error: { code: "not_found", message: "x", status: 400 } }, 404],
      [{ error: { code: "made_up_code", message: "x", status: 409 } }, 409],
      [{ error: { code: "not_found", message: "x", status: 404, stack: "at x" } }, 404],
      ["Not Found", 404],
      [undefined, 500],
    ]
    for (const [body, status] of cases) {
      const refusal = engineRefusalOf(body, status)
      expect(refusal.code).toBe("unexpected_reply")
      expect(renderEngineRefusal(refusal)).toBe(UNEXPECTED_REPLY_TEXT)
    }
  })

  it("shows the engine's text as plain words, without terminal escapes or control characters", () => {
    const body = {
      error: {
        code: "rate_limited",
        message: "\u001b[31mToo many requests.\u001b[0m\u0007 <b>Try later</b>",
        status: 429,
      },
    }
    expect(renderEngineRefusal(engineRefusalOf(body, 429))).toBe("Too many requests. <b>Try later</b>")
  })

  it("falls back to fixed policy wording when a policy refusal carries no text", () => {
    const cases: Array<[string, number, string]> = [
      ["rate_limited", 429, POLICY_REFUSAL_TEXT.rate_limited],
      ["model_not_available", 409, POLICY_REFUSAL_TEXT.model_not_available],
      ["dlp_blocked", 422, POLICY_REFUSAL_TEXT.dlp_blocked],
    ]
    for (const [code, status, text] of cases) {
      expect(renderEngineRefusal(engineRefusalOf({ error: { code, message: " ", status } }, status))).toBe(text)
    }
    expect(renderEngineRefusal(engineRefusalOf({ error: { code: "conflict", message: "", status: 409 } }, 409))).toBe(
      UNEXPECTED_REPLY_TEXT,
    )
  })

  it("takes the status from the envelope when none is given", () => {
    expect(engineRefusalOf({ error: { code: "not_found", message: "Not found", status: 404 } }).status).toBe(404)
  })
})

describe("engine compatibility", () => {
  const version = recordedExchange("getSystemVersion", "stable").response.body

  it("accepts the recorded v1 engine", () => {
    const result = compatibilityOf(200, version)
    expect(result.compatible).toBe(true)
  })

  it("tells the user to update Ellmgate when the engine predates v1", () => {
    const result = compatibilityOf(404, "Not Found")
    expect(result).toEqual({
      compatible: false,
      refusal: { code: "engine_update_required", status: 404, message: UPDATE_ELLMGATE_TEXT, updateRequired: true },
    })
  })

  it("tells the user to update Ellmgate when the engine serves an older revision", () => {
    const current = z.object({ data: z.record(z.string(), z.unknown()) }).parse(version).data
    const old = { data: { ...current, api: { version: 1, revision: 0 } } }
    const result = compatibilityOf(200, old)
    expect(result.compatible).toBe(false)
    if (!result.compatible) expect(result.refusal.code).toBe("engine_update_required")
  })

  it("refuses a reply that is not an engine version", () => {
    const result = compatibilityOf(200, { product: "other-agent", version: "1" })
    expect(result.compatible).toBe(false)
    if (!result.compatible) expect(result.refusal.code).toBe("unexpected_reply")
  })

  it("checks a fake engine over the SDK", async () => {
    const engine = createFakeEngine()
    const result = await checkEngineCompatibility(connectEngine({ baseUrl: engine.baseUrl, fetch: engine.fetch }))
    expect(result.compatible).toBe(true)
    expect(engine.received()[0]?.operationId).toBe("getSystemVersion")
  })

  it("reports the handshake refusal of a fake engine over the SDK", async () => {
    const engine = createFakeEngine({ cases: { getSystemVersion: "client-too-new" } })
    const api = connectEngine({ baseUrl: engine.baseUrl, fetch: engine.fetch })
    const result = await checkEngineCompatibility(api)
    expect(result.compatible).toBe(false)
    if (!result.compatible) expect(renderEngineRefusal(result.refusal)).toBe(UPDATE_ELLMGATE_TEXT)
  })
})
