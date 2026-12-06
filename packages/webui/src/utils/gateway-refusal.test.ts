import { describe, expect, it } from "bun:test"
import {
  GatewayRefusalError,
  PROVIDER_REQUEST_REJECTED_MESSAGE,
  providerRefusalEvent,
  refusalForCode,
  referencedFailureDelta,
  withSupportReference,
} from "./gateway-refusal"
import { codeFromError, messageFromError } from "./gateway-error-message"
import { MODEL_IMAGE_INPUT_NOTICE } from "./model-attachment-support"

const REQUEST_ID = "019a1b2c-3d4e-7f00-8a00-000000000001"

describe("withSupportReference", () => {
  it("appends only a well-formed request id", () => {
    expect(withSupportReference("Failed.", REQUEST_ID)).toBe(`Failed. Reference: ${REQUEST_ID}`)
  })

  it("leaves the message alone without a usable request id", () => {
    expect(withSupportReference("Failed.", null)).toBe("Failed.")
    expect(withSupportReference("Failed.", "<script>alert(1)</script>")).toBe("Failed.")
    expect(withSupportReference("Failed.", "https://api.example.test/v1")).toBe("Failed.")
  })
})

describe("refusalForCode", () => {
  it("names the provider rejection with the request id for support", () => {
    const refusal = refusalForCode("provider_request_rejected", REQUEST_ID)
    expect(refusal).toBeInstanceOf(GatewayRefusalError)
    expect(refusal?.code).toBe("provider_request_rejected")
    expect(refusal?.message).toBe(`${PROVIDER_REQUEST_REJECTED_MESSAGE} Reference: ${REQUEST_ID}`)
    expect(messageFromError(refusal)).toBe(`${PROVIDER_REQUEST_REJECTED_MESSAGE} Reference: ${REQUEST_ID}`)
    expect(codeFromError(refusal)).toBe("provider_request_rejected")
  })

  it("shows the model input refusal in plain words", () => {
    const refusal = refusalForCode("model_image_input_unsupported", REQUEST_ID)
    expect(refusal?.message).toBe(MODEL_IMAGE_INPUT_NOTICE)
    expect(refusal?.message).not.toContain(REQUEST_ID)
  })

  it("ignores codes outside the closed set", () => {
    expect(refusalForCode("upstream says: boom", REQUEST_ID)).toBeNull()
    expect(refusalForCode(null, REQUEST_ID)).toBeNull()
  })
})

describe("referencedFailureDelta", () => {
  it("adds the request id to a provider rejection that arrives in the stream", () => {
    expect(
      referencedFailureDelta({ type: "error", message: "The turn failed.", code: "provider_rejected" }, REQUEST_ID),
    ).toEqual({
      type: "error",
      message: `${PROVIDER_REQUEST_REJECTED_MESSAGE} Reference: ${REQUEST_ID}`,
      code: "provider_rejected",
    })
  })

  it("leaves other deltas untouched", () => {
    const delta = { type: "delta" as const, content: "hello" }
    expect(referencedFailureDelta(delta, REQUEST_ID)).toBe(delta)
    const other = { type: "error" as const, message: "Usage limit reached", code: "quota_exceeded" }
    expect(referencedFailureDelta(other, REQUEST_ID)).toBe(other)
  })
})

describe("providerRefusalEvent", () => {
  it("reports a recognised refusal with its code and the gateway request id", () => {
    expect(providerRefusalEvent("provider_request_rejected", REQUEST_ID)).toEqual({
      code: "provider_refused",
      errorCode: "provider_request_rejected",
      requestId: REQUEST_ID,
    })
    expect(providerRefusalEvent("attachment_refused", null)).toEqual({
      code: "provider_refused",
      errorCode: "attachment_refused",
      requestId: null,
    })
  })

  it("reports nothing for a code it does not recognise", () => {
    expect(providerRefusalEvent("quota_exceeded", REQUEST_ID)).toBeNull()
    expect(providerRefusalEvent(undefined, REQUEST_ID)).toBeNull()
  })
})
