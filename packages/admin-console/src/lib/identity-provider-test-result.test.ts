import { describe, expect, it } from "bun:test"
import { describeIdpTestResult } from "./identity-provider-test-result"

describe("describeIdpTestResult", () => {
  it("reports success", () => {
    expect(describeIdpTestResult({ ok: true, authorizationEndpoint: "https://idp.example/authorize" })).toEqual({
      ok: true,
      text: "Discovery succeeded. The identity provider is reachable.",
    })
  })

  it("shows the fixed message, the numeric HTTP status and the support reference", () => {
    expect(
      describeIdpTestResult({
        ok: false,
        code: "http_status",
        message: "The discovery endpoint returned an HTTP error status.",
        status: 503,
        requestId: "7d3f1a2b-4c5d-4e6f-8a9b-0c1d2e3f4a5b",
      }),
    ).toEqual({
      ok: false,
      text: "Discovery failed: The discovery endpoint returned an HTTP error status. (HTTP 503) Support reference: 7d3f1a2b-4c5d-4e6f-8a9b-0c1d2e3f4a5b",
    })
  })

  it("falls back to a generic message for unexpected payloads", () => {
    expect(describeIdpTestResult(undefined)).toEqual({ ok: false, text: "Discovery failed: unknown error" })
    expect(describeIdpTestResult({ ok: false, message: 42, requestId: "not-a-uuid" })).toEqual({
      ok: false,
      text: "Discovery failed: unknown error",
    })
  })
})
