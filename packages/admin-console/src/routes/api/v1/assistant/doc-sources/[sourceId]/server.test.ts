import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"
import { requiresCsrfCheck } from "#lib/server/request-path.ts"

const SOURCE = "44440000-0000-4000-8000-000000000004"
const state = { removed: [] as string[], missing: false, changes: [] as Array<Record<string, unknown>> }

mock.module("#lib/server/auth.ts", () => ({
  requireRole: async () => ({
    tenantId: "11110000-0000-4000-8000-000000000001",
    userId: "subject-1",
    email: "admin@example.test",
    roles: ["admin"],
    session: { id: "auth-1", csrfToken: "csrf-token" },
  }),
  validateCsrf: (request: Request, session: { csrfToken: string }) => {
    if (request.headers.get("x-csrf-token") !== session.csrfToken) throw new ApiError(403, "CSRF validation failed")
  },
}))

mock.module("#lib/server/license-features.ts", () => ({
  requireLicenseFeature: async () => undefined,
}))

mock.module("#lib/server/console-change.ts", () => ({
  recordConsoleChange: async (_auth: unknown, _request: Request, status: number, change: Record<string, unknown>) => {
    state.changes.push({ status, ...change })
  },
}))

mock.module("#lib/server/assistant-doc-sources.ts", () => ({
  removeDocumentationSource: async (_tenantId: string, sourceId: string) => {
    if (state.missing) throw new ApiError(404, "Documentation page not found", "not_found")
    state.removed.push(sourceId)
    return { id: sourceId, name: "Runbook", url: "https://handbook.example.com/runbook", kind: "page" as const }
  },
}))

const { DELETE } = await import("./+server")

function request(csrf = true): Request {
  return new Request(`http://localhost/api/v1/assistant/doc-sources/${SOURCE}`, {
    method: "DELETE",
    headers: csrf ? { "x-csrf-token": "csrf-token" } : {},
  })
}

describe("DELETE documentation source", () => {
  beforeEach(() => {
    state.removed = []
    state.missing = false
    state.changes = []
  })

  it("removes one saved page", async () => {
    const response = await DELETE({ request: request(), params: { sourceId: SOURCE } } as never)
    expect(response.status).toBe(204)
    expect(state.removed).toEqual([SOURCE])
    expect(state.changes).toEqual([
      {
        status: 204,
        resource: "assistant_doc_source",
        resourceId: SOURCE,
        action: "assistant.doc_source.deleted",
        before: { name: "Runbook", url: "https://handbook.example.com/runbook" },
        after: null,
        details: { section: "console-assistant", entity: "doc_source" },
      },
    ])
    expect(requiresCsrfCheck(`/api/v1/assistant/doc-sources/${SOURCE}`, "DELETE")).toBe(true)
    expect(requiresCsrfCheck(`/api/v1/assistant/doc-sources/${SOURCE}`, "GET")).toBe(false)
  })

  it("answers 404 when the page is not in this deployment", async () => {
    state.missing = true
    const response = await DELETE({ request: request(), params: { sourceId: SOURCE } } as never)
    expect(response.status).toBe(404)
    expect(state.changes).toEqual([])
  })

  it("rejects a delete without the CSRF token", async () => {
    const response = await DELETE({ request: request(false), params: { sourceId: SOURCE } } as never)
    expect(response.status).toBe(403)
    expect(state.removed).toEqual([])
  })
})
