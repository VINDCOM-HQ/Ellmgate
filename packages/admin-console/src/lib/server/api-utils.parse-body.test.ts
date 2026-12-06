import { describe, expect, it } from "bun:test"
import { z } from "zod"
import { ApiError, handleError, parseBody, parseInput } from "#lib/server/api-utils.ts"

const schema = z.object({ name: z.string().optional() }).strict()

function request(body: BodyInit | null, contentType?: string): Request {
  const headers = new Headers()
  if (contentType !== undefined) headers.set("content-type", contentType)
  const built = new Request("http://localhost/api/v1/thing", { method: "POST", body, headers })
  if (contentType === undefined) built.headers.delete("content-type")
  return built
}

async function statusOf(promise: Promise<unknown>): Promise<number | "ok"> {
  try {
    await promise
    return "ok"
  } catch (error) {
    if (error instanceof ApiError) return error.status
    throw error
  }
}

describe("parseBody content type", () => {
  it("accepts application/json with or without parameters", async () => {
    expect(await parseBody(request('{"name":"a"}', "application/json"), schema)).toEqual({ name: "a" })
    expect(await parseBody(request('{"name":"a"}', "application/json; charset=utf-8"), schema)).toEqual({ name: "a" })
    expect(await parseBody(request('{"name":"a"}', "Application/JSON"), schema)).toEqual({ name: "a" })
  })

  it.each([
    "text/plain;charset=UTF-8",
    "application/x-www-form-urlencoded",
    "multipart/form-data; boundary=x",
    "application/jsonp",
    "text/json",
  ])("rejects a body sent as %p with 415", async (contentType) => {
    expect(await statusOf(parseBody(request('{"name":"a"}', contentType), schema))).toBe(415)
  })

  it("rejects a body with no content type with 415", async () => {
    expect(await statusOf(parseBody(request('{"name":"a"}'), schema))).toBe(415)
  })

  it("treats an empty or whitespace body as an empty object regardless of content type", async () => {
    expect(await parseBody(request(null), schema)).toEqual({})
    expect(await parseBody(request("   ", "text/plain"), schema)).toEqual({})
  })

  it("still returns 400 for malformed JSON and schema violations", async () => {
    expect(await statusOf(parseBody(request("{nope", "application/json"), schema))).toBe(400)
    expect(await statusOf(parseBody(request('{"other":1}', "application/json"), schema))).toBe(400)
  })
})

async function refusalOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise
  } catch (error) {
    return handleError(error).json()
  }
  throw new Error("expected a refusal")
}

describe("parseBody refusal bodies", () => {
  it("answers a schema violation with invalid_request and the issues in details", async () => {
    expect(await refusalOf(parseBody(request('{"name":3}', "application/json"), schema))).toEqual({
      error: {
        code: "invalid_request",
        message: "The request is not valid",
        status: 400,
        details: { issues: [{ path: "name", message: expect.any(String) }] },
      },
    })
  })

  it("answers malformed JSON and a wrong content type with fixed codes", async () => {
    const malformed = await refusalOf(parseBody(request("{nope", "application/json"), schema))
    expect(malformed).toMatchObject({ error: { code: "invalid_request", status: 400 } })
    const wrongType = await refusalOf(parseBody(request('{"name":"a"}', "text/plain"), schema))
    expect(wrongType).toMatchObject({ error: { code: "unsupported_media_type", status: 415 } })
  })

  it("caps the number of reported issues", () => {
    const wide = z.object(Object.fromEntries(Array.from({ length: 30 }, (_, index) => [`f${index}`, z.string()])))
    try {
      parseInput(wide, {})
      throw new Error("expected a refusal")
    } catch (error) {
      if (!(error instanceof ApiError)) throw error
      expect(error.details?.issues).toHaveLength(20)
    }
  })
})

class BodyLimitError extends Error {
  readonly status = 413
  constructor() {
    super("request body size exceeded BODY_SIZE_LIMIT of 524288")
    this.name = "SvelteKitError"
  }
}

function oversizedRequest(): Request {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.error(new BodyLimitError())
    },
  })
  return new Request("http://localhost/api/v1/thing", {
    method: "POST",
    body,
    headers: { "content-type": "application/json" },
  })
}

describe("parseBody body size limit", () => {
  it("answers a body the server refused for size with 413, not a server error", async () => {
    try {
      await parseBody(oversizedRequest(), schema)
      throw new Error("expected a refusal")
    } catch (error) {
      if (!(error instanceof ApiError)) throw error
      expect(error.status).toBe(413)
      expect(error.code).toBe("payload_too_large")
      expect(error.message).not.toContain("524288")
    }
  })
})
