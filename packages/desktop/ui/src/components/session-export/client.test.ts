import { describe, expect, test } from "bun:test"
import {
  createSessionExportClient,
  failureFromBody,
  INVALID_REQUEST_CODE,
  INVALID_RESPONSE_CODE,
  NETWORK_ERROR_CODE,
  parseResponseBody,
  UNKNOWN_ERROR_CODE,
} from "./client"
import { SessionExportApi } from "@vindcom/platform-core/schemas/session-export-api"
import { isUuidV7 } from "@ellmgate-ai/sdk/request-id"
import { POLICY, PREVIEW, SUMMARY } from "./test-fixtures"

type Captured = { url: string; init: RequestInit | undefined }

function fakeFetch(status: number, body: unknown, captured: Captured[]) {
  return async (url: string, init?: RequestInit) => {
    captured.push({ url, init })
    return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } })
  }
}

describe("parseResponseBody", () => {
  test("parses a valid policy response", () => {
    const result = parseResponseBody(SessionExportApi.PolicyStatus, 200, { policy: POLICY, available: true })
    expect(result).toEqual({ ok: true, data: { policy: POLICY, available: true } })
  })

  test("rejects a policy with unknown fields because the shared policy schema is strict", () => {
    const result = parseResponseBody(SessionExportApi.PolicyStatus, 200, {
      policy: { ...POLICY, extra: 1 },
      available: true,
    })
    expect(result).toEqual({ ok: false, status: 200, code: INVALID_RESPONSE_CODE })
  })

  test("parses a preview and a list of summaries", () => {
    expect(parseResponseBody(SessionExportApi.Preview, 200, PREVIEW).ok).toBe(true)
    expect(parseResponseBody(SessionExportApi.SummaryList, 200, { data: [SUMMARY], nextCursor: null }).ok).toBe(true)
  })

  test("refuses a bare list or a summary missing its typed fields", () => {
    expect(parseResponseBody(SessionExportApi.SummaryList, 200, [SUMMARY]).ok).toBe(false)
    const { producer: _producer, ...partial } = SUMMARY
    expect(parseResponseBody(SessionExportApi.SummaryList, 200, { data: [partial], nextCursor: null }).ok).toBe(false)
  })

  test("rejects a malformed preview", () => {
    const result = parseResponseBody(SessionExportApi.Preview, 200, { ...PREVIEW, bytes: -1 })
    expect(result.ok).toBe(false)
  })

  test("maps an error body to its code and message", () => {
    const result = parseResponseBody(SessionExportApi.Preview, 410, {
      error: { code: "preview_expired", message: "expired", status: 410 },
    })
    expect(result).toEqual({ ok: false, status: 410, code: "preview_expired", message: "expired" })
    expect(parseResponseBody(SessionExportApi.Preview, 410, { error: "expired", code: "preview_expired" })).toEqual({
      ok: false,
      status: 410,
      code: UNKNOWN_ERROR_CODE,
      message: undefined,
    })
  })

  test("falls back to an unknown code when the error body has no code", () => {
    expect(failureFromBody(500, "boom")).toEqual({
      ok: false,
      status: 500,
      code: UNKNOWN_ERROR_CODE,
      message: undefined,
    })
  })
})

describe("headers", () => {
  test("sends the client and workspace headers, encoding the workspace path", async () => {
    const captured: Captured[] = []
    const client = createSessionExportClient({
      baseUrl: "http://x",
      fetch: fakeFetch(200, { data: PREVIEW }, captured),
      directory: "/work/café",
    })
    await client.preview("s")
    const headers = new Headers(captured[0]?.init?.headers)
    expect(headers.get("x-ellmgate-workspace")).toBe(encodeURIComponent("/work/café"))
    expect(headers.get("x-ellmgate-client")).toMatch(/^desktop\/[A-Za-z0-9.+-]+; api=1; rev=1$/)
    expect(headers.get("content-type")).toBe("application/json")
  })

  test("gives every request a fresh UUIDv7 request id", async () => {
    const captured: Captured[] = []
    const client = createSessionExportClient({ baseUrl: "http://x", fetch: fakeFetch(200, {}, captured) })
    await client.policy()
    await client.policy()
    const [first, second] = captured.map((call) => new Headers(call.init?.headers).get("x-request-id") ?? "")
    expect(isUuidV7(first ?? "")).toBe(true)
    expect(second).not.toBe(first)
  })
})

describe("createSessionExportClient", () => {
  test("requests a desktop preview for the session", async () => {
    const captured: Captured[] = []
    const client = createSessionExportClient({
      baseUrl: "http://127.0.0.1:4096/",
      fetch: fakeFetch(200, { data: PREVIEW }, captured),
      directory: "/work/app",
    })
    const result = await client.preview("ses 1")
    expect(result.ok).toBe(true)
    expect(captured[0]?.url).toBe("http://127.0.0.1:4096/api/v1/sessions/ses%201/export-previews")
    expect(captured[0]?.init?.method).toBe("POST")
    expect(captured[0]?.init?.body).toBe(JSON.stringify({ surface: "desktop" }))
  })

  test("sends each export with a fresh Idempotency-Key", async () => {
    const captured: Captured[] = []
    const client = createSessionExportClient({ baseUrl: "http://x", fetch: fakeFetch(201, {}, captured) })
    const request = {
      previewId: "p".repeat(32),
      audience: { users: ["7d1f2e3c-4b5a-4c6d-8e9f-0a1b2c3d4e5f"], access: "view" as const },
    }
    await client.create("s", request)
    await client.create("s", request)
    const keys = captured.map((call) => new Headers(call.init?.headers).get("Idempotency-Key") ?? "")
    expect(keys.every((key) => /^[A-Za-z0-9_-]{16,128}$/.test(key))).toBe(true)
    expect(keys[0]).not.toBe(keys[1])
    expect(new Headers(captured[0]?.init?.headers).get("Idempotency-Key")).toBe(keys[0] ?? "")
    expect(captured[0]?.url).toBe("http://x/api/v1/sessions/s/exports")
  })

  test("refuses an invalid export request without calling the engine", async () => {
    const captured: Captured[] = []
    const client = createSessionExportClient({ baseUrl: "http://x", fetch: fakeFetch(201, {}, captured) })
    const result = await client.create("s", {
      previewId: "",
      audience: { users: [], roles: [], departments: [], access: "view" },
    })
    expect(result).toEqual({ ok: false, status: 0, code: INVALID_REQUEST_CODE })
    expect(captured).toHaveLength(0)
  })

  test("trims and caps the audience query", async () => {
    const captured: Captured[] = []
    const client = createSessionExportClient({ baseUrl: "http://x", fetch: fakeFetch(200, {}, captured) })
    await client.audience(`  ${"a".repeat(150)}  `)
    expect(captured[0]?.url).toBe(`http://x/api/v1/session-export-audience?query=${"a".repeat(100)}`)
  })

  test("reads the exports page from its data field", async () => {
    const captured: Captured[] = []
    const page = { data: [SUMMARY], nextCursor: null }
    const client = createSessionExportClient({ baseUrl: "http://x", fetch: fakeFetch(200, page, captured) })
    expect(await client.list("mine")).toEqual({ ok: true, data: page })
    expect(captured[0]?.url).toBe("http://x/api/v1/session-exports?scope=mine")
  })

  test("reads a revocation with its time", async () => {
    const revocation = { id: SUMMARY.id, revoked: true, revokedAt: "2026-10-02T00:00:00.000Z" }
    const client = createSessionExportClient({ baseUrl: "http://x", fetch: fakeFetch(200, { data: revocation }, []) })
    expect(await client.revoke(SUMMARY.id)).toEqual({ ok: true, data: revocation })
  })

  test("reads the policy from its data envelope and refuses a bare policy", async () => {
    const body = { policy: POLICY, available: true }
    const wrapped = createSessionExportClient({ baseUrl: "http://x", fetch: fakeFetch(200, { data: body }, []) })
    expect(await wrapped.policy()).toEqual({ ok: true, data: body })
    const captured: Captured[] = []
    const bare = createSessionExportClient({ baseUrl: "http://x", fetch: fakeFetch(200, body, captured) })
    expect(await bare.policy()).toEqual({ ok: false, status: 200, code: INVALID_RESPONSE_CODE })
    expect(captured[0]?.url).toBe("http://x/api/v1/session-export-policy")
  })

  test("reports a network error when fetch throws", async () => {
    const client = createSessionExportClient({
      baseUrl: "http://x",
      fetch: async () => {
        throw new Error("offline")
      },
    })
    expect(await client.list("shared")).toEqual({ ok: false, status: 0, code: NETWORK_ERROR_CODE })
  })
})
