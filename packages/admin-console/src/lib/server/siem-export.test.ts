import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "@vindcom/platform-core/http/api-error"
import { SiemRecordV1 } from "@vindcom/platform-core/schemas/siem-record"
import type { SiemWebhookDelivery } from "@vindcom/platform-core/enterprise-contracts/observability"

let results: Array<Array<Record<string, unknown>>> = []
let limits: number[] = []
let deliveries: SiemWebhookDelivery[] = []
let deliveryError: Error | null = null
let destinationError: ApiError | null = null
const destination = {
  webhookUrl: "https://siem.example/ingest",
  signingSecret: "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw",
}

mock.module("#db", () => ({
  db: () => ({
    select: () => ({
      from: () => ({
        where: () => ({
          orderBy: () => ({
            limit: async (value: number) => {
              limits.push(value)
              return results.shift() ?? []
            },
          }),
        }),
      }),
    }),
  }),
}))
mock.module("./enterprise-loader", () => ({
  enterpriseScannersLoaded: () => false,
  getLoadedEnterpriseScanners: () => {
    throw new Error("Community test")
  },
  loadSiemExportEngine: async () => ({
    postSiemExportWebhook: async (delivery: SiemWebhookDelivery) => {
      deliveries.push(delivery)
      if (deliveryError) throw deliveryError
    },
  }),
}))
mock.module("./siem-signing-secret", () => ({
  siemExportDestination: async () => {
    if (destinationError) throw destinationError
    return destination
  },
}))
const { runManualSiemExport } = await import("./siem-export")
const config = { tenantId: "a0000000-0000-4000-8000-000000000001", includeAudit: true, includeLogs: true }

function uuid(index: number): string {
  return `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`
}

function audit(index: number, details: Record<string, unknown> = {}) {
  return {
    id: uuid(index),
    actorId: uuid(999),
    actorEmail: null,
    action: "a",
    resource: "r",
    resourceId: null,
    details,
    ipAddress: null,
    createdAt: new Date("2026-11-16T00:00:00Z"),
    chainSeq: null,
    prevHash: null,
    rowHash: null,
    signature: null,
    signedAt: null,
  }
}

function log(index: number) {
  return {
    id: uuid(10_000 + index),
    serviceName: "gateway",
    level: "info",
    message: "m",
    requestId: null,
    traceId: null,
    sessionId: null,
    userId: null,
    attributes: {},
    timestamp: new Date("2026-11-16T00:00:00Z"),
    createdAt: new Date("2026-11-16T00:00:00Z"),
  }
}

describe("bounded complete manual SIEM exports", () => {
  beforeEach(() => {
    results = []
    limits = []
    deliveries = []
    deliveryError = null
    destinationError = null
  })
  it("delivers every selected row as signed SiemRecordV1 lines to the configured destination", async () => {
    results = [[audit(1)], [log(1)]]
    const result = await runManualSiemExport(config)
    expect(limits).toEqual([5001, 5001])
    expect(result.exportedLines).toBe(2)
    const delivery = deliveries[0]!
    expect(delivery.webhookUrl).toBe(destination.webhookUrl)
    expect(delivery.signingSecret).toBe(destination.signingSecret)
    expect(delivery.batchId).toBe(result.batchId)
    expect(delivery.batchId).toMatch(/^siem_[0-9a-f]{32}$/)
    expect(delivery.payload.endsWith("\n")).toBe(true)
    const types = delivery.payload
      .split("\n")
      .slice(0, -1)
      .map((line) => SiemRecordV1.parse(JSON.parse(line)).type)
    expect(types).toEqual(["audit", "application_log"])
  })
  it("refuses before reading rows when no destination or signing secret is configured", async () => {
    destinationError = new ApiError(409, "missing", "siem_signing_secret_missing")
    await expect(runManualSiemExport(config)).rejects.toMatchObject({ status: 409 })
    expect(limits).toHaveLength(0)
    expect(deliveries).toHaveLength(0)
  })
  it("does not deliver an empty selection", async () => {
    results = [[], []]
    expect(await runManualSiemExport(config)).toEqual({ exportedLines: 0, batchId: null })
    expect(deliveries).toHaveLength(0)
  })
  it("rejects a row-truncated selection rather than claiming a complete export", async () => {
    results = [Array.from({ length: 5001 }, (_, id) => audit(id)), []]
    await expect(runManualSiemExport(config)).rejects.toMatchObject({ status: 413 })
    expect(deliveries).toHaveLength(0)
  })
  it("applies the row bound across both event streams", async () => {
    results = [Array.from({ length: 3000 }, (_, id) => audit(id)), Array.from({ length: 2001 }, (_, id) => log(id))]
    await expect(runManualSiemExport(config)).rejects.toMatchObject({ status: 413 })
  })
  it("rejects a byte-oversized payload with a narrower-range explanation", async () => {
    results = [[audit(1, { blob: "x".repeat(5 * 1024 * 1024) })], []]
    await expect(runManualSiemExport(config)).rejects.toThrow("narrower time range")
    expect(deliveries).toHaveLength(0)
  })
  it("propagates delivery failure rather than returning success", async () => {
    results = [[audit(1)], []]
    deliveryError = new Error("Webhook failed")
    await expect(runManualSiemExport(config)).rejects.toThrow("Webhook failed")
    expect(deliveries).toHaveLength(1)
  })
  it("rejects invalid, reversed or overlong ranges before reading rows", async () => {
    for (const range of [
      { since: new Date("invalid"), until: new Date() },
      { since: new Date("2026-10-02"), until: new Date("2026-10-01") },
      { since: new Date("2026-10-01"), until: new Date("2026-10-09") },
    ])
      await expect(runManualSiemExport({ ...config, ...range })).rejects.toMatchObject({ status: 400 })
    expect(limits).toHaveLength(0)
  })
})
