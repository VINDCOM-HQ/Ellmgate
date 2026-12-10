import { describe, expect, it, mock } from "bun:test"
import type { AuthContext } from "#lib/server/auth.ts"
import type { AssistantToolContext } from "#lib/server/assistant-tools.ts"

mock.module("#lib/server/assistant-doc-sources.ts", () => ({
  searchConsoleDocumentation: async () => ({
    source: "https://docs.ellmgate.ai",
    results: [
      {
        title: "Install with Docker Compose",
        url: "https://docs.ellmgate.ai/deploy/docker-compose/",
        excerpt: "This is the supported way to install Ellmgate.",
      },
    ],
    pinned: [{ name: "Runbook", url: "https://handbook.example.com/runbook" }],
  }),
}))

const { executeAssistantTool } = await import("#lib/server/assistant-tools.ts")

function context(): AssistantToolContext {
  const auth: AuthContext = {
    tenantId: "tenant-1",
    userId: "user-1",
    email: "admin@example.com",
    roles: ["admin"],
    session: null,
  }
  return {
    auth,
    permissionFlags: {},
    sessionId: "s-1",
    traceId: "t-1",
    userId: "user-1",
    requestIp: "127.0.0.1",
  }
}

describe("search_official_docs", () => {
  it("is available without elevated permissions", async () => {
    const result = await executeAssistantTool(context(), "search_official_docs", { query: "docker compose" })
    expect(result).toEqual({
      source: "https://docs.ellmgate.ai",
      results: [
        {
          title: "Install with Docker Compose",
          url: "https://docs.ellmgate.ai/deploy/docker-compose/",
          excerpt: "This is the supported way to install Ellmgate.",
        },
      ],
      pinned: [{ name: "Runbook", url: "https://handbook.example.com/runbook" }],
    })
  })
})
