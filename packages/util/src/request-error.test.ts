import { describe, expect, it } from "bun:test"
import { requestErrorCode, requestErrorMessage } from "./request-error"

const FALLBACK = "The request did not go through"

describe("requestErrorMessage", () => {
  it("reads the message from the house error envelope", () => {
    const envelope = { error: { code: "sign_in_required", message: "Sign in to continue.", status: 401 } }
    expect(requestErrorMessage(envelope, FALLBACK)).toBe("Sign in to continue.")
  })

  it("reads a message nested under data", () => {
    expect(requestErrorMessage({ data: { message: "Quota reached." } }, FALLBACK)).toBe("Quota reached.")
  })

  it("reads the message of a thrown Error", () => {
    expect(requestErrorMessage(new Error("Network down"), FALLBACK)).toBe("Network down")
  })

  it("reads a top-level message", () => {
    expect(requestErrorMessage({ message: "Not found" }, FALLBACK)).toBe("Not found")
  })

  it("does not show a bare thrown string, only structured messages", () => {
    expect(requestErrorMessage("raw text from somewhere", FALLBACK)).toBe(FALLBACK)
  })

  it("never renders an object as [object Object]", () => {
    expect(requestErrorMessage({ error: { code: "x" } }, FALLBACK)).toBe(FALLBACK)
    expect(requestErrorMessage({ status: 500 }, FALLBACK)).toBe(FALLBACK)
    expect(requestErrorMessage([1, 2], FALLBACK)).toBe(FALLBACK)
  })

  it("falls back for blank, missing or non-text messages", () => {
    expect(requestErrorMessage(undefined, FALLBACK)).toBe(FALLBACK)
    expect(requestErrorMessage(null, FALLBACK)).toBe(FALLBACK)
    expect(requestErrorMessage({ message: "   " }, FALLBACK)).toBe(FALLBACK)
    expect(requestErrorMessage(new Error(""), FALLBACK)).toBe(FALLBACK)
    expect(requestErrorMessage({ error: { message: 42 } }, FALLBACK)).toBe(FALLBACK)
  })

  it("prefers the envelope over a generic Error message", () => {
    const thrown = Object.assign(new Error("Request failed"), { error: { message: "Licence expired." } })
    expect(requestErrorMessage(thrown, FALLBACK)).toBe("Licence expired.")
  })
})

describe("requestErrorCode", () => {
  it("reads the code from the house error envelope", () => {
    expect(requestErrorCode({ error: { code: "invalid_id", message: "The id is not valid" } })).toBe("invalid_id")
  })

  it("reads a code nested under data", () => {
    expect(requestErrorCode({ data: { code: "not_found" } })).toBe("not_found")
  })

  it("returns nothing when there is no usable code", () => {
    expect(requestErrorCode(new Error("x"))).toBeUndefined()
    expect(requestErrorCode({ error: { code: 7 } })).toBeUndefined()
    expect(requestErrorCode({ error: { code: "  " } })).toBeUndefined()
    expect(requestErrorCode("invalid_id")).toBeUndefined()
    expect(requestErrorCode(null)).toBeUndefined()
  })
})
