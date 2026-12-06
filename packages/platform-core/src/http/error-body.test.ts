import { describe, expect, it } from "bun:test"
import path from "node:path"
import z from "zod"
import {
  ERROR_CODE_HEADER,
  ErrorResponse,
  errorBody,
  errorCodeOf,
  errorDetailsOf,
  errorMessageOf,
  errorResponse,
  genericCode,
  genericMessage,
  parseErrorText,
  readErrorResponse,
} from "./error-body"

const FIXTURE = path.join(import.meta.dir, "../../test/fixtures/error-envelope/error-response.json")

const Case = z.object({ name: z.string(), body: z.unknown() })
const Fixture = z.object({
  genericCodes: z.array(z.object({ status: z.number(), code: z.string() })),
  valid: z.array(Case),
  invalid: z.array(Case),
})

async function fixture(): Promise<z.infer<typeof Fixture>> {
  return Fixture.parse(JSON.parse(await Bun.file(FIXTURE).text()))
}

describe("ErrorResponse against the shared fixture", () => {
  it("accepts every valid body unchanged", async () => {
    const { valid } = await fixture()
    expect(valid.length).toBeGreaterThanOrEqual(5)
    for (const entry of valid) {
      const parsed = ErrorResponse.safeParse(entry.body)
      expect({ name: entry.name, ok: parsed.success }).toEqual({ name: entry.name, ok: true })
      expect(parsed.data).toEqual(entry.body as ErrorResponse)
    }
  })

  it("refuses every invalid body", async () => {
    const { invalid } = await fixture()
    expect(invalid.length).toBeGreaterThanOrEqual(10)
    for (const entry of invalid) {
      expect({ name: entry.name, ok: ErrorResponse.safeParse(entry.body).success }).toEqual({
        name: entry.name,
        ok: false,
      })
    }
  })

  it("maps statuses to the same generic codes as the Rust type", async () => {
    const { genericCodes } = await fixture()
    for (const entry of genericCodes) {
      expect({ status: entry.status, code: genericCode(entry.status) }).toEqual(entry)
    }
  })
})

describe("errorBody", () => {
  it("fills the generic code and message from the status", () => {
    expect(errorBody({ status: 404 })).toEqual({ code: "not_found", message: genericMessage(404), status: 404 })
  })

  it("keeps a valid code and replaces an invalid one", () => {
    expect(errorBody({ status: 409, code: "session_busy", message: "Busy" }).code).toBe("session_busy")
    expect(errorBody({ status: 409, code: "Session-Busy", message: "Busy" }).code).toBe("conflict")
  })

  it("treats a status outside 400 to 599 as an internal error", () => {
    expect(errorBody({ status: 200 }).status).toBe(500)
    expect(errorBody({ status: 200 }).code).toBe("internal_error")
  })

  it("carries details, retry and request id only when set", () => {
    const body = errorBody({
      status: 429,
      details: { limit: 5 },
      retryAfterSeconds: 3,
      requestId: "rq_1",
    })
    expect(body).toEqual({
      code: "rate_limited",
      message: genericMessage(429),
      status: 429,
      details: { limit: 5 },
      retryAfterSeconds: 3,
      requestId: "rq_1",
    })
    expect(ErrorResponse.safeParse({ error: errorBody({ status: 400, requestId: null }) }).success).toBe(true)
  })
})

describe("errorResponse", () => {
  it("sends the envelope with the code header, no-store and Retry-After", async () => {
    const response = errorResponse({ status: 503, code: "console_unavailable", retryAfterSeconds: 7 })
    expect(response.status).toBe(503)
    expect(response.headers.get(ERROR_CODE_HEADER)).toBe("console_unavailable")
    expect(response.headers.get("retry-after")).toBe("7")
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(response.headers.get("content-type")).toBe("application/json")
    const parsed = await readErrorResponse(response)
    expect(parsed?.error.code).toBe("console_unavailable")
  })
})

describe("readers", () => {
  it("read the message and code of a house envelope only", () => {
    const envelope = { error: errorBody({ status: 403, code: "license_required", message: "Licence needed" }) }
    expect(errorMessageOf(envelope, "fallback")).toBe("Licence needed")
    expect(errorMessageOf({ error: "flat" }, "fallback")).toBe("fallback")
    expect(errorCodeOf(envelope)).toBe("license_required")
    expect(errorCodeOf({ error: "flat" }, "quota_exceeded")).toBe("quota_exceeded")
    expect(errorCodeOf({ error: "flat" }, "Bad Header")).toBeNull()
  })

  it("shows validation issues in place of the fixed message", () => {
    const envelope = {
      error: errorBody({
        status: 400,
        code: "invalid_request",
        details: {
          issues: [
            { path: "name", message: "Required" },
            { path: "", message: "Too many keys" },
          ],
        },
      }),
    }
    expect(errorMessageOf(envelope, "fallback")).toBe("name: Required; Too many keys")
    expect(errorDetailsOf(envelope)).toEqual({
      issues: [
        { path: "name", message: "Required" },
        { path: "", message: "Too many keys" },
      ],
    })
    expect(errorDetailsOf({ error: "flat" })).toEqual({})
  })

  it("refuses text that is not an envelope or is too large", () => {
    expect(parseErrorText("not json")).toBeNull()
    expect(parseErrorText("")).toBeNull()
    expect(
      parseErrorText(JSON.stringify({ error: errorBody({ status: 400, message: "x".repeat(70_000) }) })),
    ).toBeNull()
  })
})
