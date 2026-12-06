import { afterEach, describe, expect, test } from "bun:test"
import { hookState, makeEvent, runHandle } from "./hooks.server.test-support"

type ResolveFn = Parameters<typeof runHandle>[1]

function resolveWith(body: string, init: ResponseInit): ResolveFn {
  const resolve = async () => new Response(body, init)
  return Object.assign(resolve, { calls: 0 }) as unknown as ResolveFn
}

const BASELINE = {
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "strict-origin-when-cross-origin",
  "x-robots-tag": "noindex, nofollow",
} as const

function expectBaseline(response: Response): void {
  for (const [name, value] of Object.entries(BASELINE)) expect(response.headers.get(name)).toBe(value)
  expect(response.headers.get("x-request-id")).toBeTruthy()
}

async function envelopeOf(response: Response): Promise<{ code: string; message: string; status: number }> {
  expect(response.headers.get("content-type")).toBe("application/json")
  const parsed: { error: { code: string; message: string; status: number } } = await response.json()
  return parsed.error
}

afterEach(() => {
  hookState.addressAllowance = Number.POSITIVE_INFINITY
})

describe("handle: page error responses", () => {
  test("an unknown page keeps its 404, is never cached and is not indexed", async () => {
    const response = await runHandle(
      makeEvent({ path: "/no-such-page" }),
      resolveWith("<html>not found</html>", { status: 404, headers: { "content-type": "text/html" } }),
    )
    expect(response.status).toBe(404)
    expect(response.headers.get("content-type")).toBe("text/html")
    expect(response.headers.get("cache-control")).toBe("no-store")
    expectBaseline(response)
  })

  test("a signed-out request for an unknown page is answered 404, not redirected", async () => {
    const response = await runHandle(
      makeEvent({ path: "/no-such-page" }),
      resolveWith("<html>not found</html>", { status: 404, headers: { "content-type": "text/html" } }),
    )
    expect(response.headers.get("location")).toBeNull()
    expect(response.status).toBe(404)
  })

  test("a page server failure is never cached", async () => {
    const response = await runHandle(
      makeEvent({ path: "/models" }),
      resolveWith("<html>error</html>", { status: 500, headers: { "content-type": "text/html" } }),
    )
    expect(response.headers.get("cache-control")).toBe("no-store")
    expectBaseline(response)
  })
})

describe("handle: API error responses", () => {
  test.each(["/api/v1/no-such-route", "/api/nope", "/internal/v1/nope"])(
    "an unknown API path %p answers a JSON 404 without echoing the path",
    async (path) => {
      const response = await runHandle(
        makeEvent({ path }),
        resolveWith(`Not Found: ${path}`, { status: 404, headers: { "content-type": "text/html" } }),
      )
      expect(response.status).toBe(404)
      const body = await envelopeOf(response)
      expect(body).toMatchObject({ code: "not_found", message: "Not found", status: 404 })
      expect(JSON.stringify(body)).not.toContain(path)
      expect(response.headers.get("cache-control")).toBe("no-store")
      expectBaseline(response)
    },
  )

  test("a wrong method answers 405 with Allow in the JSON shape", async () => {
    const response = await runHandle(
      makeEvent({ path: "/api/v1/models", method: "GET" }),
      resolveWith("PUT method not allowed", { status: 405, headers: { allow: "GET, POST" } }),
    )
    expect(response.status).toBe(405)
    expect(response.headers.get("allow")).toBe("GET, POST")
    expect(await envelopeOf(response)).toMatchObject({ code: "method_not_allowed", status: 405 })
  })

  test("an oversized body refused by the server answers a JSON 413", async () => {
    const response = await runHandle(
      makeEvent({ path: "/api/v1/models" }),
      resolveWith("Content-length of 9999999 exceeds limit of 524288 bytes.", { status: 413 }),
    )
    const body = await envelopeOf(response)
    expect(body).toMatchObject({ code: "payload_too_large", status: 413 })
    expect(JSON.stringify(body)).not.toContain("524288")
  })

  test("an unexpected server failure answers a generic 500 with no stack or path", async () => {
    const response = await runHandle(
      makeEvent({ path: "/api/v1/models" }),
      resolveWith("Error: boom\n    at load (/srv/app/src/routes/api/v1/models/+server.ts:12:3)", {
        status: 500,
        headers: { "content-type": "text/plain" },
      }),
    )
    const body = await envelopeOf(response)
    expect(body).toMatchObject({ code: "internal_error", message: "Internal server error", status: 500 })
    expect(JSON.stringify(body)).not.toContain("/srv/app")
    expectBaseline(response)
  })

  test.each([
    [502, "upstream_failed"],
    [503, "service_unavailable"],
    [504, "upstream_timeout"],
  ])("a %p carries its generic code", async (status, code) => {
    const response = await runHandle(
      makeEvent({ path: "/api/v1/models" }),
      resolveWith("upstream said db.internal:5432 refused", { status }),
    )
    const body = await envelopeOf(response)
    expect(body.code).toBe(code)
    expect(JSON.stringify(body)).not.toContain("db.internal")
  })
})

describe("handle: responses refused before routing carry the baseline headers", () => {
  test("a malformed path answers a JSON 400", async () => {
    const response = await runHandle(makeEvent({ path: "/api/v1/%E0%A4%A" }))
    expect(response.status).toBe(400)
    expect((await envelopeOf(response)).status).toBe(400)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expectBaseline(response)
  })

  test("a cross-site write answers a JSON 403", async () => {
    const response = await runHandle(
      makeEvent({ path: "/api/v1/models", method: "POST", fetchSite: "cross-site", cookies: { __session: "x" } }),
    )
    expect(response.status).toBe(403)
    expect((await envelopeOf(response)).status).toBe(403)
    expectBaseline(response)
  })

  test("a rate-limited request answers a JSON 429 with Retry-After", async () => {
    hookState.addressAllowance = 0
    const response = await runHandle(makeEvent({ path: "/api/v1/models" }))
    expect(response.status).toBe(429)
    expect(response.headers.get("retry-after")).toBeTruthy()
    expect((await envelopeOf(response)).code).toBe("rate_limited")
    expect(response.headers.get("cache-control")).toBe("no-store")
    expectBaseline(response)
  })
})
