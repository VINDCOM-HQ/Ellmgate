import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { HouseClient } from "@vindcom/platform-core/http/client-header"
import { REQUEST_ID_HEADER, isUuidV7 } from "@vindcom/platform-core/http/request-id"
import {
  ACTIVATION_ERROR_CODE_HEADER,
  ACTIVATION_SERVER_ERROR_CODES,
  ACTIVATION_SERVER_ERROR_TEXT,
  readActivationServerErrorCode,
} from "./activation-error-codes"
import {
  ActivationHttpError,
  activationErrorCode,
  activationErrorMessage,
  throwActivationHttpError,
} from "./activation-http"
import { activationFailureReply } from "./activation-failure"
import { postActivationHeartbeat } from "./activation-heartbeat-client"
import { submitEnterpriseLicenseRequest } from "./activation-client"
import { readActivationFixture } from "./activation-contract-fixtures/read-fixture"

const ACTIVATION_URL = "https://activation.example.com"
const TENANT_ID = "11111111-2222-4333-8444-555555555555"
const TENANT_API_KEY = `ellmgate_${"5a".repeat(32)}`
const FALLBACK = { status: 400, error: "fallback" }

function coded(code: string): Headers {
  return new Headers({ [ACTIVATION_ERROR_CODE_HEADER]: code })
}

function codedResponse(status: number, code: string | null, body: unknown): Response {
  const headers = code === null ? undefined : { [ACTIVATION_ERROR_CODE_HEADER]: code }
  return Response.json(body, { status, headers })
}

async function caught(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => null,
    (thrown: unknown) => thrown,
  )
}

describe("readActivationServerErrorCode", () => {
  test("reads a known closed code from the response header", () => {
    expect(readActivationServerErrorCode(coded("license_revoked"))).toBe("license_revoked")
    expect(readActivationServerErrorCode(coded(" no_active_license "))).toBe("no_active_license")
  })

  test("ignores a missing, unknown or oversized code", () => {
    expect(readActivationServerErrorCode(new Headers())).toBeNull()
    expect(readActivationServerErrorCode(coded("totally_new_code"))).toBeNull()
    expect(readActivationServerErrorCode(coded("x".repeat(200)))).toBeNull()
    expect(readActivationServerErrorCode(coded("License_Revoked"))).toBeNull()
  })

  test("gives every closed code console text that never repeats the server's English", () => {
    expect(Object.keys(ACTIVATION_SERVER_ERROR_TEXT).sort()).toEqual([...ACTIVATION_SERVER_ERROR_CODES].sort())
    for (const text of Object.values(ACTIVATION_SERVER_ERROR_TEXT)) {
      if (text !== null) expect(text).not.toMatch(/license/)
    }
  })
})

describe("activation refusals read the closed code first", () => {
  test("maps each refusal on its merits to a rejection with its own text", () => {
    expect(activationErrorCode(403, "license_revoked")).toBe("activation_rejected")
    expect(activationErrorMessage("activation_rejected", "license_revoked")).toBe("This licence key has been revoked.")
    expect(activationErrorCode(403, "tenant_suspended")).toBe("activation_rejected")
    expect(activationErrorCode(409, "license_tier_unsupported")).toBe("activation_rejected")
    expect(activationErrorCode(404, "no_active_license")).toBe("activation_rejected")
  })

  test("keeps credential refusals, conflicts and outages on their status class", () => {
    expect(activationErrorCode(401, "unauthorized")).toBe("activation_unauthorized")
    expect(activationErrorCode(403, "heartbeat_signature_invalid")).toBe("activation_unauthorized")
    expect(activationErrorCode(409, "license_request_pending")).toBe("activation_conflict")
    expect(activationErrorCode(503, "license_revoked")).toBe("activation_unavailable")
    expect(activationErrorCode(429, "rate_limited")).toBe("activation_rate_limited")
  })

  test("falls back to the status and its fixed text without a known code", () => {
    expect(activationErrorCode(401, null)).toBe("activation_unauthorized")
    expect(activationErrorMessage("activation_conflict", null)).toBe(
      "This licence key is already bound to another deployment.",
    )
    expect(activationErrorMessage("activation_unauthorized", "unauthorized")).toBe(
      "The activation server did not accept this deployment's credentials.",
    )
  })

  test("an HTTP error carries the code's text and the console status of its class", () => {
    const error = new ActivationHttpError(403, null, "tenant_suspended")
    expect(error.upstreamCode).toBe("tenant_suspended")
    expect(error.body).toEqual({
      status: 422,
      code: "activation_rejected",
      message: ACTIVATION_SERVER_ERROR_TEXT.tenant_suspended ?? "",
    })
    expect(new ActivationHttpError(403, null).body.code).toBe("activation_blocked")
  })

  test("a 403 without the server's code is a block in front of the server, not a credentials refusal", () => {
    expect(activationErrorCode(403, null)).toBe("activation_blocked")
    expect(activationErrorCode(403, "forbidden")).toBe("activation_unauthorized")
    expect(activationErrorCode(401, null)).toBe("activation_unauthorized")
    expect(new ActivationHttpError(403, null).body).toEqual({
      status: 502,
      code: "activation_blocked",
      message:
        "A firewall or proxy between this console and the activation server blocked this request. Check that any outbound proxy allows activation.ellmgate.ai, and contact VINDCOM support if it keeps happening.",
    })
  })

  test("only a 403 with no code header at all is a block; a code this console does not know stays a refusal", async () => {
    const unknown = await caught(throwActivationHttpError(codedResponse(403, "some_future_code", { error: "x" })))
    if (!(unknown instanceof ActivationHttpError)) throw new Error("expected an ActivationHttpError")
    expect(unknown.upstreamCode).toBeNull()
    expect(unknown.body.code).toBe("activation_unauthorized")
    const bare = await caught(throwActivationHttpError(new Response("<html>Forbidden</html>", { status: 403 })))
    if (!(bare instanceof ActivationHttpError)) throw new Error("expected an ActivationHttpError")
    expect(bare.body.code).toBe("activation_blocked")
  })

  test("throwActivationHttpError reads the header and never forwards the server's text", async () => {
    const thrown = await caught(
      throwActivationHttpError(codedResponse(403, "license_revoked", { error: "License key has been revoked /srv" })),
    )
    if (!(thrown instanceof ActivationHttpError)) throw new Error("expected an ActivationHttpError")
    expect(thrown.body.message).toBe("This licence key has been revoked.")
    expect(JSON.stringify(thrown.body)).not.toContain("/srv")
    expect(activationFailureReply(thrown, FALLBACK)).toEqual({
      status: 422,
      error: "This licence key has been revoked.",
    })
  })
})

describe("activation calls the console makes", () => {
  let restore: (() => void) | null = null

  afterEach(() => {
    restore?.()
    restore = null
  })

  function respondWith(respond: () => Response): Headers[] {
    const seen: Headers[] = []
    const spy = spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      seen.push(new Headers(init?.headers))
      return respond()
    })
    restore = () => spy.mockRestore()
    return seen
  }

  test("a pending Enterprise request answers its own text, not the licence-binding conflict", async () => {
    const key = readActivationFixture("request-encryption-key.json")
    let call = 0
    respondWith(() => {
      call += 1
      if (call === 1) return Response.json(key)
      return codedResponse(409, "license_request_pending", { error: "pending" })
    })
    const thrown = await caught(
      submitEnterpriseLicenseRequest({
        activationServerUrl: ACTIVATION_URL,
        payload: {
          tenantId: TENANT_ID,
          tenantName: "Acme Corp",
          registrationToken: "9".repeat(64),
          registrantEmail: "admin@acme.example",
        },
      }),
    )
    expect(thrown).toBeInstanceOf(ActivationHttpError)
    expect(activationFailureReply(thrown, FALLBACK)).toEqual({
      status: 409,
      error: "An Enterprise licence request is already pending for this deployment.",
    })
  })

  test("every activation call carries the house client and request id headers", async () => {
    const seen = respondWith(() => codedResponse(403, "no_active_license", { error: "No active license" }))
    await postActivationHeartbeat({
      activationServerUrl: ACTIVATION_URL,
      tenantApiKey: TENANT_API_KEY,
      payload: { tenantId: TENANT_ID, licenseKey: "IRB-KEY" },
    })
    expect(isUuidV7(seen[0]?.get(REQUEST_ID_HEADER) ?? "")).toBe(true)
    expect(seen[0]?.get(HouseClient.HEADER)).toBe(HouseClient.current(HouseClient.ADMIN_CONSOLE))
    expect(seen[0]?.get("user-agent")).toMatch(/^Ellmgate-Admin-Console\//)
    expect(seen[0]?.get("authorization")).toBe(`Bearer ${TENANT_API_KEY}`)
  })

  test.each([
    ["heartbeat_signature_required", "hmac_signature"],
    ["heartbeat_signature_invalid", "hmac_signature"],
    ["no_active_license", "no_active_license"],
    ["heartbeat_replayed", "other"],
  ] as const)("a heartbeat refused with %s is the %s refusal whatever the text", async (code, refusal) => {
    respondWith(() => codedResponse(403, code, { error: "reworded text" }))
    const delivery = await postActivationHeartbeat({
      activationServerUrl: ACTIVATION_URL,
      tenantApiKey: TENANT_API_KEY,
      payload: { tenantId: TENANT_ID, licenseKey: "IRB-KEY" },
    })
    expect(delivery).toMatchObject({ kind: "rejected", status: 403, refusal })
  })

  test.each([
    ["HMAC signature required", "hmac_signature"],
    ["HMAC signature verification failed", "hmac_signature"],
    ["No active license", "no_active_license"],
    ["Something else", "other"],
  ] as const)("a heartbeat refused without a code falls back to the text %s", async (text, refusal) => {
    respondWith(() => codedResponse(403, null, { error: text }))
    const delivery = await postActivationHeartbeat({
      activationServerUrl: ACTIVATION_URL,
      tenantApiKey: TENANT_API_KEY,
      payload: { tenantId: TENANT_ID, licenseKey: "IRB-KEY" },
    })
    expect(delivery).toMatchObject({ kind: "rejected", status: 403, refusal })
  })
})
