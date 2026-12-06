import { beforeEach, describe, expect, it, mock } from "bun:test"

const reported: Array<{ context: string; tenantId: string | undefined; error: unknown }> = []
const inserted: unknown[] = []
let insertFailure: Error | null = null

mock.module("#db", () => ({
  db: () => ({
    insert: () => ({
      values: async (row: unknown) => {
        if (insertFailure) throw insertFailure
        inserted.push(row)
      },
    }),
  }),
}))

mock.module("#lib/server/audit-signing.ts", () => ({
  signAuditRow: async <T>(row: T) => ({ ...row, signature: "sig", signedAt: new Date(0) }),
  reportAuditWriteFailure: (context: string, tenantId: string | undefined, error: unknown) => {
    reported.push({ context, tenantId, error })
  },
}))

const { ASSISTANT_TOOL_AUDIT_CONTEXT, recordAssistantToolAudit } = await import("./assistant-tool-audit")

const auditInput: Parameters<typeof recordAssistantToolAudit>[0] = {
  auth: { tenantId: "tenant-a", userId: "user-a", email: "user-a@example.test", roles: [], session: null },
  userId: "user-a",
  sessionId: "session-a",
  traceId: "trace-a",
  toolName: "list_models",
  denied: false,
  requestIp: "127.0.0.1",
}

beforeEach(() => {
  reported.length = 0
  inserted.length = 0
  insertFailure = null
})

describe("recordAssistantToolAudit", () => {
  it("writes the signed audit row without reporting a failure", async () => {
    await recordAssistantToolAudit(auditInput)
    expect(inserted).toHaveLength(1)
    expect(reported).toEqual([])
  })

  it("reports the audit write failure instead of swallowing it", async () => {
    const failure = new Error("connection reset")
    insertFailure = failure
    await recordAssistantToolAudit(auditInput)
    expect(inserted).toEqual([])
    expect(reported).toEqual([{ context: ASSISTANT_TOOL_AUDIT_CONTEXT, tenantId: "tenant-a", error: failure }])
  })
})
