import { describe, expect, it } from "bun:test"
import { z } from "zod"
import { DeviceAuditRecord } from "@vindcom/platform-core/security/device-audit-record"
import { createDeviceAuditSigner } from "@vindcom/platform-core/testing/device-audit-signer"
import { AuditReport } from "./audit-report"

const HEAD = "a".repeat(64)
const PREV = "b".repeat(64)
const KEY = Buffer.alloc(32, 7).toString("base64url")

const report: AuditReport.Body = {
  deviceId: "734c7152057092bf42de8c87720012cd1cc3cdb5faed712403bdc02343caad0d",
  agentType: "tui",
  firstSequence: 10,
  lastSequence: 14,
  records: 5,
  integrityAlerts: 1,
  prev: PREV,
  head: HEAD,
  key: KEY,
}

const liveness: AuditReport.Body = {
  ...report,
  firstSequence: null,
  lastSequence: null,
  records: 0,
  integrityAlerts: 0,
  prev: null,
  head: null,
  key: null,
}

describe("AuditReport.Body", () => {
  it("accepts a report of records and a liveness report", () => {
    expect(AuditReport.Body.parse(report)).toEqual(report)
    expect(AuditReport.Body.parse(liveness)).toEqual(liveness)
  })

  it("refuses unknown fields, so no content can ride along", () => {
    expect(AuditReport.Body.safeParse({ ...report, event: { toolName: "bash" } }).success).toBe(false)
    expect(AuditReport.Body.safeParse({ ...report, tenantId: "t" }).success).toBe(false)
  })

  it("refuses a record count that does not match the sequence range", () => {
    expect(AuditReport.Body.safeParse({ ...report, records: 4 }).success).toBe(false)
    expect(AuditReport.Body.safeParse({ ...report, firstSequence: 15, records: 0, integrityAlerts: 0 }).success).toBe(
      true,
    )
    expect(AuditReport.Body.safeParse({ ...report, firstSequence: 15 }).success).toBe(false)
  })

  it("needs the range and the head for a report of records", () => {
    expect(AuditReport.Body.safeParse({ ...report, head: null }).success).toBe(false)
    expect(AuditReport.Body.safeParse({ ...report, firstSequence: null }).success).toBe(false)
    expect(AuditReport.Body.safeParse({ ...report, lastSequence: null }).success).toBe(false)
  })

  it("refuses malformed hashes, keys, agent types and bounds", () => {
    expect(AuditReport.Body.safeParse({ ...report, head: HEAD.toUpperCase() }).success).toBe(false)
    expect(AuditReport.Body.safeParse({ ...report, prev: "a".repeat(63) }).success).toBe(false)
    expect(AuditReport.Body.safeParse({ ...report, key: `${KEY}=` }).success).toBe(false)
    expect(AuditReport.Body.safeParse({ ...report, agentType: "webui" }).success).toBe(false)
    expect(AuditReport.Body.safeParse({ ...report, deviceId: "" }).success).toBe(false)
    expect(AuditReport.Body.safeParse({ ...report, deviceId: "d".repeat(129) }).success).toBe(false)
    expect(AuditReport.Body.safeParse({ ...liveness, records: -1 }).success).toBe(false)
    expect(AuditReport.Body.safeParse({ ...liveness, records: AuditReport.MAX_RECORDS + 1 }).success).toBe(false)
    expect(AuditReport.Body.safeParse({ ...report, integrityAlerts: 1.5 }).success).toBe(false)
    expect(AuditReport.Body.safeParse({ ...report, firstSequence: -1 }).success).toBe(false)
  })

  it("caps one report at the engine window size", () => {
    expect(AuditReport.MAX_RECORDS).toBe(100_000)
    const widest = {
      ...report,
      firstSequence: 0,
      lastSequence: AuditReport.MAX_RECORDS - 1,
      records: AuditReport.MAX_RECORDS,
    }
    expect(AuditReport.Body.safeParse(widest).success).toBe(true)
    expect(
      AuditReport.Body.safeParse({
        ...widest,
        lastSequence: AuditReport.MAX_RECORDS,
        records: AuditReport.MAX_RECORDS + 1,
      }).success,
    ).toBe(false)
  })

  it("refuses more integrity alerts than records", () => {
    expect(AuditReport.Body.safeParse({ ...report, integrityAlerts: 6 }).success).toBe(false)
    expect(AuditReport.Body.safeParse({ ...liveness, integrityAlerts: 1 }).success).toBe(false)
  })

  it("takes an optional signature of the exact shape", () => {
    const signature = "A".repeat(86)
    expect(AuditReport.Body.safeParse({ ...report, signature }).success).toBe(true)
    expect(AuditReport.Body.safeParse({ ...report, signature: "A".repeat(85) }).success).toBe(false)
    expect(AuditReport.Body.safeParse({ ...report, signature: `${"A".repeat(85)}=` }).success).toBe(false)
  })
})

const ReportVector = z.object({
  deviceId: z.string(),
  agentType: z.literal("tui"),
  firstSequence: z.number(),
  lastSequence: z.number(),
  records: z.number(),
  integrityAlerts: z.number(),
  prev: z.string(),
  head: z.string(),
  text: z.string(),
  signature: z.string(),
})
const vectors = z
  .object({ reports: z.array(ReportVector).min(1) })
  .parse(await Bun.file(new URL("../security/device-audit-record.vectors.json", import.meta.url)).json())

describe("AuditReport.signedText", () => {
  it("reproduces the shared vector text, and the vector signature holds for it", () => {
    for (const vector of vectors.reports) {
      const { text, signature, ...fields } = vector
      const signer = text.split("\n").at(-1) ?? ""
      const body = AuditReport.Body.parse({ ...fields, key: signer })
      expect(AuditReport.signedText(body)).toBe(text)
      expect(DeviceAuditRecord.signatureHolds(text, signature, signer)).toBe(true)
      const tampered = text
        .split("\n")
        .map((line, index) => (index === 4 ? "44" : line))
        .join("\n")
      expect(DeviceAuditRecord.signatureHolds(tampered, signature, signer)).toBe(false)
    }
  })

  it("has no text for a liveness report, a missing key or prev, or a device id the engine does not sign", () => {
    expect(AuditReport.signedText(liveness)).toBeNull()
    expect(AuditReport.signedText({ ...report, key: null })).toBeNull()
    expect(AuditReport.signedText({ ...report, prev: null })).toBeNull()
    expect(AuditReport.signedText({ ...report, deviceId: "device-1" })).toBeNull()
  })

  it("binds every field, so a signed report cannot be replayed with another range or head", () => {
    const signer = createDeviceAuditSigner(report.deviceId)
    const signed = signer.signReport({ ...report, key: signer.key })
    const holds = (body: AuditReport.Body) =>
      DeviceAuditRecord.signatureHolds(AuditReport.signedText(body) ?? "", signed.signature ?? "", signer.key)
    expect(holds(signed)).toBe(true)
    expect(holds({ ...signed, firstSequence: 11, lastSequence: 15 })).toBe(false)
    expect(holds({ ...signed, head: "c".repeat(64) })).toBe(false)
    expect(holds({ ...signed, prev: "c".repeat(64) })).toBe(false)
    expect(holds({ ...signed, integrityAlerts: 0 })).toBe(false)
    expect(holds({ ...signed, agentType: "desktop" })).toBe(false)
  })
})

describe("AuditReport.ReplyBody", () => {
  it("is a strict recorded flag", () => {
    expect(AuditReport.ReplyBody.parse({ data: { recorded: true } })).toEqual({ data: { recorded: true } })
    expect(AuditReport.ReplyBody.safeParse({ data: { recorded: true, extra: 1 } }).success).toBe(false)
  })
})
