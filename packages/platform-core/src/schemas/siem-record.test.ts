import { describe, expect, it } from "bun:test"
import {
  SIEM_RECORD_TRUNCATION_BYTES,
  SiemRecordV1,
  encodeSiemRecordLine,
  siemApplicationLogRecord,
  siemAuditRecord,
  siemBatchId,
  siemRecordLine,
  type SiemApplicationLogSource,
  type SiemAuditSource,
} from "./siem-record"

const auditRow: SiemAuditSource = {
  id: "0b6f2c7e-6c2d-4f5e-9a11-2d3c4b5a6f70",
  actorId: "1c7f3d8e-7d3e-4a6f-8b22-3e4d5c6b7a81",
  actorEmail: "admin@corp.example",
  action: "security_config.update",
  resource: "security_config",
  resourceId: null,
  details: { changed: ["siemExportEnabled"] },
  ipAddress: "10.0.0.4",
  createdAt: new Date("2026-11-16T01:02:03.000Z"),
  chainSeq: 42,
  prevHash: "a".repeat(64),
  rowHash: "b".repeat(64),
  signature: "c".repeat(64),
  signedAt: "2026-11-16T01:02:03.000Z",
}

const logRow: SiemApplicationLogSource = {
  id: "2d8a4e9f-8e4f-4b7a-9c33-4f5e6d7c8b92",
  serviceName: "gateway",
  level: "warn",
  message: "provider slow",
  requestId: "req-1",
  traceId: null,
  sessionId: null,
  userId: null,
  attributes: { latencyMs: 912 },
  timestamp: new Date("2026-11-16T01:02:00.000Z"),
  createdAt: new Date("2026-11-16T01:02:05.000Z"),
}

describe("SiemRecordV1", () => {
  it("maps an audit row to a versioned audit record that the schema accepts", () => {
    const record = siemAuditRecord(auditRow)
    expect(record).toEqual({
      version: 1,
      type: "audit",
      id: auditRow.id,
      occurredAt: "2026-11-16T01:02:03.000Z",
      audit: {
        actorId: auditRow.actorId,
        actorEmail: "admin@corp.example",
        action: "security_config.update",
        resource: "security_config",
        resourceId: null,
        details: { changed: ["siemExportEnabled"] },
        ipAddress: "10.0.0.4",
        chainSeq: 42,
        prevHash: "a".repeat(64),
        rowHash: "b".repeat(64),
        signature: "c".repeat(64),
        signedAt: "2026-11-16T01:02:03.000Z",
      },
    })
    expect(SiemRecordV1.parse(record)).toEqual(record)
  })

  it("maps an application log row with event time and receive time", () => {
    const record = siemApplicationLogRecord(logRow)
    expect(record.occurredAt).toBe("2026-11-16T01:02:00.000Z")
    expect(record.log.receivedAt).toBe("2026-11-16T01:02:05.000Z")
    expect(record.log.level).toBe("warn")
    expect(SiemRecordV1.parse(record)).toEqual(record)
  })

  it("never carries the tenant id or unknown row columns", () => {
    const record = siemAuditRecord({ ...auditRow, tenantId: "f9000000-0000-4000-8000-000000000009" } as SiemAuditSource)
    expect(JSON.stringify(record)).not.toContain("f9000000")
    expect(SiemRecordV1.safeParse({ ...record, tenantId: "x" }).success).toBe(false)
  })

  it("ends every encoded line with a newline", () => {
    const line = encodeSiemRecordLine(siemAuditRecord(auditRow))
    expect(line.endsWith("\n")).toBe(true)
    expect(line.indexOf("\n")).toBe(line.length - 1)
    expect(SiemRecordV1.parse(JSON.parse(line)).type).toBe("audit")
  })

  it("replaces a record above the truncation limit with a truncated marker of the same id", () => {
    const large = { ...logRow, message: "x".repeat(SIEM_RECORD_TRUNCATION_BYTES) }
    const line = siemRecordLine(siemApplicationLogRecord(large))
    const parsed = SiemRecordV1.parse(JSON.parse(line))
    expect(parsed).toMatchObject({ version: 1, type: "truncated", id: logRow.id, sourceType: "application_log" })
    expect(parsed.type === "truncated" && parsed.originalBytes).toBeGreaterThan(SIEM_RECORD_TRUNCATION_BYTES)
    expect(line.endsWith("\n")).toBe(true)
  })

  it("carries the masked console change values of a console change event", () => {
    const change = { before: { retentionDays: 30 }, after: { retentionDays: 90 }, complete: true, valuesDigest: "a".repeat(64) }
    const parsed = SiemRecordV1.parse(JSON.parse(siemRecordLine(siemAuditRecord(auditRow, change))))
    expect(parsed.type === "audit" && parsed.audit.consoleChange).toEqual(change)
    expect(siemAuditRecord(auditRow).audit.consoleChange).toBeUndefined()
  })

  it("drops oversized console change values but keeps the event and its digest", () => {
    const big = { text: "x".repeat(SIEM_RECORD_TRUNCATION_BYTES) }
    const parsed = SiemRecordV1.parse(
      JSON.parse(siemRecordLine(siemAuditRecord(auditRow, { before: big, after: big, complete: true, valuesDigest: "b".repeat(64) }))),
    )
    expect(parsed.type).toBe("audit")
    expect(parsed.type === "audit" && parsed.audit.consoleChange).toEqual({
      before: null,
      after: null,
      complete: false,
      valuesDigest: "b".repeat(64),
    })
  })

  it("keeps a record under the truncation limit intact", () => {
    const record = siemAuditRecord(auditRow)
    expect(siemRecordLine(record)).toBe(encodeSiemRecordLine(record))
  })

  it("derives one stable batch id from the payload", async () => {
    const payload = encodeSiemRecordLine(siemAuditRecord(auditRow))
    const id = await siemBatchId(payload)
    expect(id).toMatch(/^siem_[0-9a-f]{32}$/)
    expect(await siemBatchId(payload)).toBe(id)
    expect(await siemBatchId(`${payload}${payload}`)).not.toBe(id)
  })
})
