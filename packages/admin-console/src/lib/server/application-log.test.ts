import { describe, it, expect, mock } from "bun:test"

mock.module("./observability-redaction", () => ({
  redactLogEntry: (entry: unknown) => entry,
}))

const { mapLogEntryToRow } = await import("./application-log-map")

describe("application-log", () => {
  it("maps observability log entries to insert rows", () => {
    const row = mapLogEntryToRow({
      timestamp: "2026-06-18T12:00:00.000Z",
      level: "info",
      message: "request completed",
      service: "gateway",
      tenantId: "550e8400-e29b-41d4-a716-446655440000",
      requestId: "req-1",
      traceId: "trace-1",
    })
    expect(row.serviceName).toBe("gateway")
    expect(row.requestId).toBe("req-1")
    expect(row.traceId).toBe("trace-1")
  })
})
