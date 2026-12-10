import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"
import { requiresCsrfCheck } from "#lib/server/request-path.ts"

const TENANT = "11110000-0000-4000-8000-000000000001"
const SOURCE = "44440000-0000-4000-8000-000000000004"

const state = {
  mode: "ok" as "ok" | "unauthenticated" | "unlicensed" | "forbidden",
  sources: [] as Array<{ id: string; name: string; url: string; kind: "page" }>,
  added: [] as Array<{ name: string; url: string }>,
  changes: [] as Array<Record<string, unknown>>,
}

mock.module("#lib/server/auth.ts", () => ({
  requireRole: async () => {
    if (state.mode === "unauthenticated") throw new ApiError(401, "Unauthorized")
    if (state.mode === "forbidden") throw new ApiError(403, "Insufficient permissions")
    return {
      tenantId: TENANT,
      userId: "subject-1",
      email: "admin@example.test",
      roles: ["admin"],
      session: { id: "auth-1", csrfToken: "csrf-token" },
    }
  },
  validateCsrf: (request: Request, session: { csrfToken: string }) => {
    const header = request.headers.get("x-csrf-token")
    if (header !== session.csrfToken) throw new ApiError(403, "CSRF validation failed")
  },
}))

mock.module("#lib/server/license-features.ts", () => ({
  requireLicenseFeature: async () => {
    if (state.mode === "unlicensed") throw new ApiError(403, "Feature not licensed")
  },
}))

mock.module("#lib/server/console-change.ts", () => ({
  recordConsoleChange: async (_auth: unknown, _request: Request, status: number, change: Record<string, unknown>) => {
    state.changes.push({ status, ...change })
  },
}))

mock.module("#lib/server/assistant-doc-sources.ts", () => ({
  OFFICIAL_DOCUMENTATION: { name: "Ellmgate docs", url: "https://docs.ellmgate.ai", kind: "search" },
  listPinnedDocumentation: async () => state.sources,
  addDocumentationSource: async (_tenantId: string, input: { name: string; url: string }) => {
    state.added.push(input)
    return { id: SOURCE, name: input.name, url: input.url, kind: "page" as const }
  },
}))

const { GET, POST } = await import("./+server")

function request(method: string, body?: unknown, csrf = true): Request {
  return new Request("http://localhost/api/v1/assistant/doc-sources", {
    method,
    headers: {
      ...(body ? { "content-type": "application/json" } : {}),
      ...(csrf ? { "x-csrf-token": "csrf-token" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  })
}

describe("documentation sources", () => {
  beforeEach(() => {
    state.mode = "ok"
    state.sources = []
    state.added = []
    state.changes = []
  })

  it("requires a signed-in administrator and the console assistant licence", async () => {
    state.mode = "unauthenticated"
    expect((await GET({ request: request("GET") } as never)).status).toBe(401)
    state.mode = "forbidden"
    expect((await GET({ request: request("GET") } as never)).status).toBe(403)
    state.mode = "unlicensed"
    expect((await GET({ request: request("GET") } as never)).status).toBe(403)
  })

  it("lists the official docs and saved pages", async () => {
    state.sources = [{ id: SOURCE, name: "Runbook", url: "https://handbook.example.com/runbook", kind: "page" }]
    const response = await GET({ request: request("GET") } as never)
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(await response.json()).toEqual({
      data: {
        official: { name: "Ellmgate docs", url: "https://docs.ellmgate.ai", kind: "search" },
        sources: state.sources,
      },
    })
  })

  it("adds a page for an administrator", async () => {
    const response = await POST({
      request: request("POST", { name: "Runbook", url: "https://handbook.example.com/runbook" }),
    } as never)
    expect(response.status).toBe(201)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(state.added).toEqual([{ name: "Runbook", url: "https://handbook.example.com/runbook" }])
    expect(state.changes).toEqual([
      {
        status: 201,
        resource: "assistant_doc_source",
        resourceId: SOURCE,
        action: "assistant.doc_source.created",
        before: null,
        after: { name: "Runbook", url: "https://handbook.example.com/runbook" },
        details: { section: "console-assistant", entity: "doc_source" },
      },
    ])
    expect(requiresCsrfCheck("/api/v1/assistant/doc-sources", "POST")).toBe(true)
  })

  it("rejects a mutation without the CSRF token", async () => {
    const response = await POST({
      request: request("POST", { name: "Runbook", url: "https://handbook.example.com/runbook" }, false),
    } as never)
    expect(response.status).toBe(403)
    expect(state.added).toEqual([])
    expect(state.changes).toEqual([])
  })
})
