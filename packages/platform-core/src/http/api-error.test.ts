import { describe, expect, test } from "bun:test"
import { ApiError, INVALID_REQUEST_MESSAGE, invalidRequest, issuesValidationError, validationError } from "./api-error"

describe("validationError", () => {
  test("builds a 400 invalid_request with one issue and the fixed message", () => {
    const error = validationError("departmentId", "Department not found")
    expect(error).toBeInstanceOf(ApiError)
    expect(error.status).toBe(400)
    expect(error.code).toBe("invalid_request")
    expect(error.message).toBe(INVALID_REQUEST_MESSAGE)
    expect(error.details).toEqual({ issues: [{ path: "departmentId", message: "Department not found" }] })
  })

  test("caps the issue message length", () => {
    const error = validationError("", "x".repeat(500))
    const issues = error.details?.issues as Array<{ message: string }>
    expect(issues[0]?.message.length).toBe(200)
  })
})

describe("invalidRequest", () => {
  test("keeps at most twenty issues", () => {
    const error = invalidRequest(Array.from({ length: 30 }, (_, index) => ({ path: `f${index}`, message: "bad" })))
    expect((error.details?.issues as unknown[]).length).toBe(20)
    expect(error.message).toBe("The request is not valid")
  })
})

describe("issuesValidationError", () => {
  test("joins each issue path with dots", () => {
    const error = issuesValidationError({ issues: [{ path: ["audience", 0, "id"], message: "Required" }] })
    expect(error.details).toEqual({ issues: [{ path: "audience.0.id", message: "Required" }] })
  })
})
