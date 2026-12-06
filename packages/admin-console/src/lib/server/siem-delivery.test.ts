import { expect, test } from "bun:test"
import { SiemRecordV1 } from "@vindcom/platform-core/schemas/siem-record"
import { SIEM_BATCH_MAX_BYTES, buildSiemBatch, siemNdjson } from "./siem-delivery"

function uuid(index: number): string {
  return `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`
}

function auditRow(index: number, details: Record<string, unknown> = {}) {
  return {
    id: uuid(index),
    actorId: uuid(900_000),
    actorEmail: null,
    action: "gateway.chat.success",
    resource: "gateway",
    resourceId: null,
    details,
    ipAddress: null,
    createdAt: new Date(Date.UTC(2026, 10, 16, 0, 0, index % 60)),
    chainSeq: index,
    prevHash: null,
    rowHash: null,
    signature: null,
    signedAt: null,
  }
}

function logRow(index: number, message = "boot") {
  return {
    id: uuid(500_000 + index),
    serviceName: "gateway",
    level: "info",
    message,
    requestId: null,
    traceId: null,
    sessionId: null,
    userId: null,
    attributes: {},
    timestamp: new Date(Date.UTC(2026, 10, 16, 0, 1, index % 60)),
    createdAt: new Date(Date.UTC(2026, 10, 16, 0, 1, index % 60)),
  }
}

function lines(payload: string): string[] {
  expect(payload === "" || payload.endsWith("\n")).toBe(true)
  return payload.split("\n").slice(0, -1)
}

test("SIEM batches are versioned records with a newline after every line, alternating streams", () => {
  const batch = buildSiemBatch([auditRow(1), auditRow(2)], [logRow(1)])
  const records = lines(batch.payload).map((line) => SiemRecordV1.parse(JSON.parse(line)))
  expect(records.map((record) => record.type)).toEqual(["audit", "application_log", "audit"])
  expect(batch.auditIds).toEqual([uuid(1), uuid(2)])
  expect(batch.logIds).toEqual([uuid(500_001)])
})

test("an empty selection produces an empty payload", () => {
  expect(buildSiemBatch([], [])).toEqual({ payload: "", auditIds: [], logIds: [] })
})

test("SIEM batches bound bytes without silently discarding oversized records", () => {
  const rows = Array.from({ length: 20 }, (_, i) => auditRow(i, { blob: "x".repeat(100_000) }))
  const batch = buildSiemBatch(rows, [])
  expect(Buffer.byteLength(batch.payload)).toBeLessThanOrEqual(SIEM_BATCH_MAX_BYTES)
  expect(batch.auditIds).toHaveLength(20)
  const first = SiemRecordV1.parse(JSON.parse(lines(batch.payload)[0]!))
  expect(first).toMatchObject({ type: "truncated", id: uuid(0), sourceType: "audit" })
})

test("SIEM pagination acknowledges only records present in a bounded payload", () => {
  const rows = Array.from({ length: 200 }, (_, i) => logRow(i, "x".repeat(20_000)))
  const batch = buildSiemBatch([], rows)
  expect(batch.logIds.length).toBeGreaterThan(0)
  expect(batch.logIds.length).toBeLessThan(200)
  expect(lines(batch.payload)).toHaveLength(batch.logIds.length)
  expect(Buffer.byteLength(batch.payload)).toBeLessThanOrEqual(SIEM_BATCH_MAX_BYTES)
})

test("manual NDJSON keeps every record whole, audit first, one newline per record", () => {
  const payload = siemNdjson([auditRow(1, { blob: "x".repeat(100_000) })], [logRow(1)])
  const records = lines(payload).map((line) => SiemRecordV1.parse(JSON.parse(line)))
  expect(records.map((record) => record.type)).toEqual(["audit", "application_log"])
})
