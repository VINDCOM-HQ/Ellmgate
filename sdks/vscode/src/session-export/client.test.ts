import { describe, it, expect } from "bun:test"
import { SessionExport } from "@vindcom/platform-core/schemas/session-export"
import { operationOf, recordedExchange } from "../panel/engine-exchanges.test-support"
import { SessionExportClient, failureFrom, type EngineRequestInit, type EngineResponse } from "./client"

const EXPORT_ID = "11111111-2222-4333-8444-555555555555"
const USER_ID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"

interface Call {
  pathname: string
  init: EngineRequestInit
}

function respond(status: number, body: unknown): EngineResponse {
  return { status, ok: status >= 200 && status < 300, json: async () => body }
}

function recordingClient(status: number, body: unknown) {
  const calls: Call[] = []
  const client = new SessionExportClient(async (pathname, init) => {
    calls.push({ pathname, init })
    return respond(status, body)
  })
  return { client, calls }
}

function preview() {
  return {
    previewId: "0123456789abcdef0123456789abcdef",
    expiresAt: "2023-11-14T22:13:20.000Z",
    title: "Fix login",
    bytes: 2048,
    stats: { messages: 4, parts: 9, toolCalls: 2, diffs: 1, durationMs: 1200 },
    redaction: { scanner: "ellmgate-dlp", version: "1", counts: { aws_key: 1 }, total: 1 },
    includesReasoning: false,
    toolOutput: "truncated",
    truncatedToolOutputs: 0,
    omittedAttachments: 0,
  }
}

function summary(overrides: Record<string, unknown> = {}) {
  return {
    id: EXPORT_ID,
    title: "Fix login",
    tag: null,
    purpose: "colleague",
    origin: "engine",
    owner: { id: USER_ID, displayName: "Sam", email: "sam@example.test" },
    status: "live",
    legalHold: false,
    injectionSuspected: false,
    createdAt: "2026-10-01T00:00:00.000Z",
    expiresAt: "2026-10-31T00:00:00.000Z",
    revokedAt: null,
    bundleBytes: 2048,
    stats: { messages: 4, parts: 9, toolCalls: 2, diffs: 1 },
    producer: { surface: "tui", version: "1.0.0" },
    redactionCounts: {},
    audience: { users: 1, roles: 0, departments: 0, access: "view" },
    permissions: {
      via: "grant",
      readContent: true,
      update: false,
      revoke: false,
      delete: false,
      legalHold: false,
      accessLog: false,
    },
    ...overrides,
  }
}

describe("SessionExportClient.policy", () => {
  it("parses a valid policy", async () => {
    const { client, calls } = recordingClient(200, { data: { policy: SessionExport.DEFAULT_POLICY, available: true } })
    const result = await client.policy()
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.data.policy.enabled).toBe(true)
      expect(result.data.available).toBe(true)
    }
    expect(calls[0]?.pathname).toBe("/session-export-policy")
    expect(calls[0]?.init.method).toBe("GET")
  })

  it("refuses a policy that is not wrapped in its data envelope", async () => {
    const { client } = recordingClient(200, { policy: SessionExport.DEFAULT_POLICY, available: true })
    const result = await client.policy()
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.code).toBe("invalid_response")
  })

  it("rejects a malformed policy", async () => {
    const { client } = recordingClient(200, { data: { policy: { enabled: "yes" }, available: true } })
    const result = await client.policy()
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.code).toBe("invalid_response")
  })

  it("reports an unreachable engine", async () => {
    const client = new SessionExportClient(async () => {
      throw new Error("connection refused")
    })
    const result = await client.policy()
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.code).toBe("engine_unreachable")
  })
})

describe("SessionExportClient.preview and export", () => {
  it("sends the vscode surface and parses the preview", async () => {
    const { client, calls } = recordingClient(200, { data: preview() })
    const result = await client.preview("ses_1")
    expect(result.ok).toBe(true)
    expect(calls[0]?.pathname).toBe("/sessions/ses_1/export-previews")
    expect(calls[0]?.init).toEqual({ method: "POST", body: { surface: "vscode" } })
  })

  it("encodes the session id in the path", async () => {
    const { client, calls } = recordingClient(200, { data: preview() })
    await client.preview("a/b")
    expect(calls[0]?.pathname).toBe("/sessions/a%2Fb/export-previews")
  })

  it("maps an engine error code", async () => {
    const { client } = recordingClient(410, {
      error: { code: "preview_expired", message: "Preview expired", status: 410 },
    })
    const result = await client.preview("ses_1")
    expect(result).toEqual({ ok: false, status: 410, code: "preview_expired", message: "Preview expired" })
  })

  it("posts the export body and parses the result", async () => {
    const body = {
      id: EXPORT_ID,
      expiresAt: "2026-10-31T00:00:00.000Z",
      contentSha256: "9f2c1d0e8b7a6f5e4d3c2b1a09f8e7d6c5b4a39281706f5e4d3c2b1a0f9e8d7c",
      redactionCounts: { aws_key: 1 },
      injectionSuspected: false,
      replayed: false,
    }
    const { client, calls } = recordingClient(201, { data: body })
    const request = {
      previewId: "prev-1",
      purpose: "colleague" as const,
      ttlDays: 7,
      audience: { users: [USER_ID], roles: [], departments: [], access: "view" as const },
    }
    const result = await client.exportSession("ses_1", request)
    expect(result.ok).toBe(true)
    expect(calls[0]?.pathname).toBe("/sessions/ses_1/exports")
    expect(calls[0]?.init.body).toEqual(request)
    expect(calls[0]?.init.idempotent).toBe(true)
  })
})

describe("SessionExportClient lists and audience", () => {
  it("parses the shared list page with the scope query", async () => {
    const { client, calls } = recordingClient(200, { data: [summary()], nextCursor: null })
    const result = await client.list("shared")
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.data.data[0]?.id).toBe(EXPORT_ID)
    expect(calls[0]?.init.query).toEqual({ scope: "shared" })
  })

  it("rejects a bare list and a list entry with an unknown status", async () => {
    const bare = await recordingClient(200, [summary()]).client.list("shared")
    expect(bare.ok).toBe(false)
    const unknown = recordingClient(200, { data: [summary({ status: "deleted" })], nextCursor: null })
    expect((await unknown.client.list("shared")).ok).toBe(false)
  })

  it("parses the recorded list and audience exchanges", async () => {
    const listed = recordedExchange("listSessionExports", "mine")
    const list = await recordingClient(listed.response.status, listed.response.body).client.list("mine")
    expect(list).toEqual({ ok: true, data: listed.response.body })
    const searched = recordedExchange("searchSessionExportAudience", "query")
    const audience = await recordingClient(searched.response.status, searched.response.body).client.audience("ali")
    expect(audience).toEqual({ ok: true, data: (searched.response.body as { data: unknown }).data })
  })

  it("caps the audience query at 100 characters", async () => {
    const { client, calls } = recordingClient(200, {
      data: {
        users: [{ id: USER_ID, displayName: "Sam", email: "sam@example.test" }],
        roles: [],
        departments: [],
        supportRoles: [],
        audience: { users: true, roles: true, departments: true, includeSubDepartments: true },
      },
    })
    const result = await client.audience(`  ${"x".repeat(150)}  `)
    expect(result.ok).toBe(true)
    expect(calls[0]?.init.query?.query.length).toBe(100)
  })
})

describe("helpers", () => {
  it("falls back to an http code when the body has none", () => {
    expect(failureFrom(500, "boom")).toEqual({
      ok: false,
      status: 500,
      code: "http_500",
      message: "The engine refused the request (500).",
    })
  })
})

describe("recorded v1 exchanges", () => {
  it("parses the recorded export policy", async () => {
    const exchange = recordedExchange("getSessionExportPolicy", "enabled")
    const { client, calls } = recordingClient(exchange.response.status, exchange.response.body)
    const result = await client.policy()
    expect(operationOf("GET", `/api/v1${calls[0]?.pathname}`)).toBe("getSessionExportPolicy")
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.data.policy.allowedPurposes).toEqual(["colleague", "support"])
  })

  it("maps the recorded refusal when exports are disabled", async () => {
    const exchange = recordedExchange("previewSessionExport", "disabled")
    const { client, calls } = recordingClient(exchange.response.status, exchange.response.body)
    const result = await client.preview("sn_01jcz8k3m5n6p7q8r9s0t00001")
    expect(operationOf("POST", `/api/v1${calls[0]?.pathname}`)).toBe("previewSessionExport")
    expect(result).toMatchObject({ ok: false, status: 403, code: "session_exports_disabled" })
  })

  it("names only v1 routes", async () => {
    const { client, calls } = recordingClient(200, {})
    await client.policy()
    await client.preview("sn_1")
    await client.exportSession("sn_1", {
      previewId: "p",
      audience: { users: [], roles: [], departments: [], access: "view" },
    })
    await client.list("mine")
    await client.audience("x")
    expect(calls.map((call) => operationOf(call.init.method, `/api/v1${call.pathname}`))).toEqual([
      "getSessionExportPolicy",
      "previewSessionExport",
      "createSessionExport",
      "listSessionExports",
      "searchSessionExportAudience",
    ])
  })
})
