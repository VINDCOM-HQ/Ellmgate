import { beforeEach, describe, expect, mock, test } from "bun:test"
import { getTableName } from "drizzle-orm"
import type { McpToolCallCapture } from "@vindcom/platform-core/schemas/mcp-tool-call-capture"

const TENANT = "a0000000-0000-4000-8000-000000000001"
const SERVER = "c0000000-0000-4000-8000-000000000003"
const OTHER_SERVER = "c0000000-0000-4000-8000-000000000004"
const USER = "e0000000-0000-4000-8000-000000000005"

let retentionOutcome: number | Error = 14
const sealed: Array<{ value: Record<string, unknown>; tenantId: string }> = []

mock.module("#db", () => ({
  db: () => {
    throw new Error("database must not be touched in unit tests")
  },
  withTenantDbTransaction: async () => {
    throw new Error("database must not be touched in unit tests")
  },
}))

mock.module("#lib/server/secret-fields.ts", () => ({
  encryptTenantField: async (value: Record<string, unknown>, tenantId: string) => {
    sealed.push({ value, tenantId })
    return `sealed:${JSON.stringify(value)}`
  },
  readTenantField: async <T>(encrypted: string | null, _tenantId: string, fallback: T) =>
    encrypted?.startsWith("sealed:") ? (JSON.parse(encrypted.slice("sealed:".length)) as T) : fallback,
}))

mock.module("#lib/server/observability-retention-policy.ts", () => ({
  loadRetentionPolicy: async () => {
    if (retentionOutcome instanceof Error) throw retentionOutcome
    return { policy: { applicationLogDays: 30, traceSpanDays: retentionOutcome, auditTrailDays: 365 } }
  },
}))

const captures = await import("./mcp-tool-call-captures")

function call(overrides: Partial<McpToolCallCapture.Call> = {}): McpToolCallCapture.Call {
  return {
    occurredAt: "2026-11-28T09:30:00.000Z",
    mcpServerId: SERVER,
    toolName: "search",
    wireName: "jira_search",
    surface: "engine",
    userId: USER,
    outcome: "completed",
    isError: false,
    durationMs: 120,
    payloadsWithheld: false,
    arguments: '{"q":"[REDACTED]"}',
    result: "one result",
    argumentsTruncated: false,
    resultTruncated: false,
    ...overrides,
  }
}

function writer(servers: Array<{ id: string; capturePayloads: boolean }>) {
  const inserted: Array<Record<string, unknown>> = []
  const selectedTables: string[] = []
  return {
    inserted,
    selectedTables,
    select() {
      return {
        from(table: unknown) {
          selectedTables.push(getTableName(table as never))
          return { where: async () => servers }
        },
      }
    },
    insert(table: unknown) {
      return {
        values: async (rows: Array<Record<string, unknown>>) => {
          expect(getTableName(table as never)).toBe("mcp_tool_call_capture")
          inserted.push(...rows)
        },
      }
    },
  }
}

beforeEach(() => {
  retentionOutcome = 14
  sealed.length = 0
})

describe("captureRow", () => {
  test("sets the retention expiry from the window and carries the metadata", () => {
    const row = captures.captureRow(TENANT, call({ requestId: "01936f3e-8a4b-7c2d-9e1f-0a1b2c3d4e5f" }), "sealed", 30)
    expect(row.tenantId).toBe(TENANT)
    expect(row.retentionExpiresAt.toISOString()).toBe("2026-12-28T09:30:00.000Z")
    expect(row.requestId).toBe("01936f3e-8a4b-7c2d-9e1f-0a1b2c3d4e5f")
    expect(row.sessionId).toBeNull()
    expect(row.payloadEnc).toBe("sealed")
    expect(row.payloadsWithheld).toBe(false)
  })

  test("a call with nothing sealed is recorded as withheld", () => {
    expect(captures.captureRow(TENANT, call(), null, 30).payloadsWithheld).toBe(true)
  })
})

describe("payloadsToSeal", () => {
  test("never seals a withheld call", () => {
    expect(
      captures.payloadsToSeal(call({ payloadsWithheld: true, arguments: undefined, result: undefined })),
    ).toBeNull()
  })

  test("seals only the payloads that are present", () => {
    expect(captures.payloadsToSeal(call({ result: undefined }))).toEqual({ arguments: '{"q":"[REDACTED]"}' })
  })
})

describe("insertMcpToolCallCaptures", () => {
  test("seals the payloads with the tenant data key and stores no plaintext column", async () => {
    const fake = writer([{ id: SERVER, capturePayloads: true }])
    const stored = await captures.insertMcpToolCallCaptures(fake as never, TENANT, [call()], 14)
    expect(stored).toBe(1)
    expect(sealed).toEqual([{ value: { arguments: '{"q":"[REDACTED]"}', result: "one result" }, tenantId: TENANT }])
    const row = fake.inserted[0] ?? {}
    expect(Object.keys(row)).not.toContain("arguments")
    expect(Object.keys(row)).not.toContain("result")
    expect(String(row.payloadEnc)).toStartWith("sealed:")
    expect(fake.selectedTables).toEqual(["mcp_server"])
  })

  test("drops a call for a server whose capture is off or that this tenant does not hold", async () => {
    const fake = writer([{ id: SERVER, capturePayloads: false }])
    const stored = await captures.insertMcpToolCallCaptures(
      fake as never,
      TENANT,
      [call(), call({ mcpServerId: OTHER_SERVER })],
      14,
    )
    expect(stored).toBe(0)
    expect(fake.inserted).toEqual([])
    expect(sealed).toEqual([])
  })

  test("stores a withheld call as metadata only", async () => {
    const fake = writer([{ id: SERVER, capturePayloads: true }])
    await captures.insertMcpToolCallCaptures(
      fake as never,
      TENANT,
      [call({ payloadsWithheld: true, arguments: undefined, result: undefined, outcome: "timed_out" })],
      14,
    )
    expect(sealed).toEqual([])
    expect(fake.inserted[0]?.payloadEnc).toBeNull()
    expect(fake.inserted[0]?.payloadsWithheld).toBe(true)
    expect(fake.inserted[0]?.outcome).toBe("timed_out")
  })
})

describe("captureRetentionDays", () => {
  test("follows the trace span window of the observability retention policy", async () => {
    retentionOutcome = 7
    expect(await captures.captureRetentionDays(TENANT)).toBe(7)
  })

  test("falls back to the 30 day default when the policy cannot be read", async () => {
    retentionOutcome = new Error("db down")
    expect(await captures.captureRetentionDays(TENANT)).toBe(captures.MCP_TOOL_CALL_CAPTURE_DEFAULT_RETENTION_DAYS)
    expect(captures.MCP_TOOL_CALL_CAPTURE_DEFAULT_RETENTION_DAYS).toBe(30)
  })
})

describe("selectMcpToolCallsPage", () => {
  function reader(rows: Array<Record<string, unknown>>) {
    const builder = {
      from: () => builder,
      where: () => builder,
      orderBy: () => builder,
      limit: async () => rows,
    }
    return { select: () => builder }
  }

  function stored(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    const sealed = JSON.stringify({ arguments: "{}", result: "partial" })
    return {
      id: "f0000000-0000-4000-8000-000000000006",
      occurredAt: new Date("2026-11-28T09:30:00.000Z"),
      position: "2026-11-28T09:30:00.000000Z",
      toolName: "search",
      wireName: "jira_search",
      surface: "agentic",
      userId: USER,
      integrationKeyId: null,
      requestId: null,
      sessionId: null,
      outcome: "completed",
      isError: false,
      durationMs: 12,
      payloadsWithheld: false,
      argumentsTruncated: false,
      resultTruncated: true,
      payloadEnc: `sealed:${sealed}`,
      ...overrides,
    }
  }

  test("opens the sealed payloads and never returns the ciphertext", async () => {
    const page = await captures.selectMcpToolCallsPage(
      reader([stored()]) as never,
      TENANT,
      SERVER,
      { limit: 25 },
      new Date(),
    )
    expect(page.data[0]?.arguments).toBe("{}")
    expect(page.data[0]?.result).toBe("partial")
    expect(page.data[0]?.resultTruncated).toBe(true)
    expect(JSON.stringify(page)).not.toContain("sealed:")
    expect(JSON.stringify(page)).not.toContain("payloadEnc")
    expect(page.nextCursor).toBeNull()
  })

  test("a withheld row returns no payload", async () => {
    const page = await captures.selectMcpToolCallsPage(
      reader([stored({ payloadsWithheld: true, payloadEnc: null })]) as never,
      TENANT,
      SERVER,
      { limit: 25 },
      new Date(),
    )
    expect(page.data[0]?.arguments).toBeNull()
    expect(page.data[0]?.result).toBeNull()
  })

  test("pages with a cursor when more rows remain", async () => {
    const page = await captures.selectMcpToolCallsPage(
      reader([stored(), stored({ id: "f0000000-0000-4000-8000-000000000007" })]) as never,
      TENANT,
      SERVER,
      { limit: 1 },
      new Date(),
    )
    expect(page.data).toHaveLength(1)
    expect(page.nextCursor).not.toBeNull()
  })
})
