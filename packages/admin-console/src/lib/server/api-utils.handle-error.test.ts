import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from "bun:test"

mock.module("./application-log-sink", () => ({
  enqueueApplicationLog: () => {},
  drainApplicationLogs: async () => true,
}))
mock.module("./rotating-log-file", () => ({
  RotatingLogFile: class {
    async write() {}
  },
}))
const { ApiError, handleError } = await import("./api-utils")
const { runWithRequestContext } = await import("./server-logger")

const REQUEST_ID = "7d3f1a2b-4c5d-4e6f-8a9b-0c1d2e3f4a5b"
const EMAIL = "admin@example.test"
const SEALED_TOKEN = "ek2:QmFzZTY0U2VhbGVkVG9rZW5DaXBoZXJ0ZXh0VmFsdWVGb3JUZXN0aW5nT25seQ=="
const TOKEN_HASH = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"
const ROW_ID = "3f1c2b7e-8d4a-4c1b-9e2f-6a7b8c9d0e1f"
const INSERT_SQL =
  'insert into "enrollment_token" ("id", "token_hash", "sealed_token", "creator_email") values ($1, $2, $3, $4)'

class DrizzleQueryError extends Error {
  readonly query = INSERT_SQL
  readonly params = [ROW_ID, TOKEN_HASH, SEALED_TOKEN, EMAIL]
  constructor() {
    super(`Failed query: ${INSERT_SQL}\nparams: ${ROW_ID},${TOKEN_HASH},${SEALED_TOKEN},${EMAIL}`)
    this.cause = Object.assign(new Error(`invalid input syntax for type uuid: "${EMAIL}"`), {
      name: "PostgresError",
      code: "22P02",
      where: `unnamed portal parameter $4 = '${EMAIL}'`,
      parameters: this.params,
    })
  }
}

let errorSpy: ReturnType<typeof spyOn>

beforeEach(() => {
  errorSpy = spyOn(console, "error").mockImplementation(() => {})
})

afterEach(() => {
  errorSpy.mockRestore()
})

function loggedLines(): string[] {
  return errorSpy.mock.calls.map((call: unknown[]) => call.map((part) => String(part)).join(" "))
}

describe("handleError", () => {
  it("logs one structured, redacted record for an unhandled database failure", async () => {
    const response = runWithRequestContext(REQUEST_ID, () => handleError(new DrizzleQueryError()))
    const lines = loggedLines()
    expect(lines).toHaveLength(1)
    const printed = lines[0] ?? ""
    for (const secret of [EMAIL, SEALED_TOKEN, TOKEN_HASH, ROW_ID, "params", "unnamed portal", "values ("]) {
      expect(printed).not.toContain(secret)
    }
    const record = JSON.parse(printed) as Record<string, unknown>
    expect(record).toMatchObject({
      level: "error",
      service: "admin-console",
      requestId: REQUEST_ID,
      errorName: "DrizzleQueryError",
      errorCode: "22P02",
      dbOperation: "insert",
      dbRelation: "enrollment_token",
    })
    expect(record.errorStack).toBeUndefined()
    expect(typeof record.timestamp).toBe("string")
    expect(String(record.timestamp)).toMatch(/Z$/)

    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({
      error: { code: "internal_error", message: "Internal server error", status: 500, requestId: REQUEST_ID },
    })
  })

  it("keeps the client body generic for non-database errors carrying paths and stacks", async () => {
    const error = new Error("ENOENT: open '/srv/app/secrets/key.pem'")
    const response = runWithRequestContext(REQUEST_ID, () => handleError(error))
    const body = await response.json()
    expect(body).toEqual({
      error: { code: "internal_error", message: "Internal server error", status: 500, requestId: REQUEST_ID },
    })
    expect(JSON.stringify(body)).not.toContain("/srv/app")
    expect(loggedLines()[0]).not.toContain("/srv/app")
  })

  it("omits the request id from the body when there is no request context", async () => {
    const response = handleError("boom")
    expect(await response.json()).toEqual({
      error: { code: "internal_error", message: "Internal server error", status: 500 },
    })
  })

  it("logs deliberate 5xx ApiErrors while keeping their status and message", async () => {
    const response = runWithRequestContext(REQUEST_ID, () => handleError(new ApiError(503, "Gateway unavailable")))
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({
      error: { code: "service_unavailable", message: "Gateway unavailable", status: 503, requestId: REQUEST_ID },
    })
    const lines = loggedLines()
    expect(lines).toHaveLength(1)
    expect(JSON.parse(lines[0] ?? "{}")).toMatchObject({ errorName: "ApiError", requestId: REQUEST_ID, status: 503 })
  })

  it("leaves ApiError 4xx responses unchanged and does not log them", async () => {
    const response = handleError(new ApiError(409, "Conflict", "token_conflict"))
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ error: { code: "token_conflict", message: "Conflict", status: 409 } })
    expect(response.headers.get("x-ellmgate-error-code")).toBe("token_conflict")
    const plain = handleError(new ApiError(404, "Not found"))
    expect(await plain.json()).toEqual({ error: { code: "not_found", message: "Not found", status: 404 } })
    expect(errorSpy).not.toHaveBeenCalled()
  })

  it("turns a code-like message into the code with a generic message", async () => {
    const response = handleError(new ApiError(400, "invalid_days"))
    expect(await response.json()).toEqual({
      error: { code: "invalid_days", message: "The request is not valid", status: 400 },
    })
  })

  it("carries details and Retry-After from the ApiError", async () => {
    const response = handleError(
      new ApiError(429, "Slow down", "rate_limited", { details: { limit: 5 }, retryAfterSeconds: 9 }),
    )
    expect(response.headers.get("retry-after")).toBe("9")
    expect(await response.json()).toEqual({
      error: { code: "rate_limited", message: "Slow down", status: 429, details: { limit: 5 }, retryAfterSeconds: 9 },
    })
  })

  it("answers a server body-size refusal as a generic 413 without the limit", async () => {
    const limit = Object.assign(new Error("Content-length of 9999999 exceeds limit of 524288 bytes."), {
      name: "SvelteKitError",
      status: 413,
    })
    const response = runWithRequestContext(REQUEST_ID, () => handleError(limit))
    expect(response.status).toBe(413)
    const body = await response.json()
    expect(body.error).toMatchObject({ code: "payload_too_large", status: 413 })
    expect(JSON.stringify(body)).not.toContain("524288")
  })
})
