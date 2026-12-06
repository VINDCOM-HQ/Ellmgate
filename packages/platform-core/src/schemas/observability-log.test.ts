import { describe, expect, it } from "bun:test"
import path from "node:path"
import z from "zod"
import {
  IDEMPOTENCY_KEY_PATTERN,
  OBSERVABILITY_ATTRIBUTE_KEY_PATTERN,
  OBSERVABILITY_LOG_LEVELS,
  OBSERVABILITY_LOG_LIMITS,
  OBSERVABILITY_SERVICE_PATTERN,
  ObservabilityIngestBatchSchema,
  ObservabilityIngestEntrySchema,
  utf8ByteLength,
} from "./observability-log"

const FIXTURE = path.join(import.meta.dir, "../../test/fixtures/observability/log-ingest.json")

const Repeat = z.object({
  field: z.string(),
  unit: z.string(),
  count: z.number().int(),
  suffix: z.string().optional(),
})
const Case = z.object({ name: z.string(), entry: z.record(z.string(), z.unknown()), repeat: Repeat.optional() })
const Fixture = z.object({
  limits: z.record(z.string(), z.number()),
  entryFields: z.array(z.string()),
  levels: z.array(z.string()),
  servicePattern: z.string(),
  idempotencyKeyPattern: z.string(),
  attributeKeyPattern: z.string(),
  valid: z.array(Case),
  invalid: z.array(Case),
})

async function fixture(): Promise<z.infer<typeof Fixture>> {
  return Fixture.parse(JSON.parse(await Bun.file(FIXTURE).text()))
}

function expand(testCase: z.infer<typeof Case>): Record<string, unknown> {
  if (!testCase.repeat) return testCase.entry
  const { field, unit, count, suffix } = testCase.repeat
  return { ...testCase.entry, [field]: unit.repeat(count) + (suffix ?? "") }
}

function entry(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { occurredAt: "2026-11-16T00:00:00.000Z", level: "info", message: "m", service: "gateway", ...overrides }
}

function accepts(attributes: Record<string, unknown>): boolean {
  return ObservabilityIngestEntrySchema.safeParse(entry({ attributes })).success
}

describe("log ingest contract against the shared fixture", () => {
  it("exports exactly the fixture limits, levels and patterns", async () => {
    const shared = await fixture()
    expect(shared.limits).toEqual({ ...OBSERVABILITY_LOG_LIMITS })
    expect(shared.levels).toEqual([...OBSERVABILITY_LOG_LEVELS])
    expect(OBSERVABILITY_SERVICE_PATTERN.source).toBe(shared.servicePattern)
    expect(IDEMPOTENCY_KEY_PATTERN.source).toBe(shared.idempotencyKeyPattern)
    expect(OBSERVABILITY_ATTRIBUTE_KEY_PATTERN.source).toBe(shared.attributeKeyPattern)
    expect(shared.entryFields).toEqual(Object.keys(ObservabilityIngestEntrySchema.shape))
  })

  it("keeps the batch budget below one MiB", () => {
    expect(OBSERVABILITY_LOG_LIMITS.maxBatchBytes).toBeLessThan(1_048_576)
  })

  it("accepts every valid fixture entry", async () => {
    for (const testCase of (await fixture()).valid) {
      expect({ name: testCase.name, ok: ObservabilityIngestEntrySchema.safeParse(expand(testCase)).success }).toEqual({
        name: testCase.name,
        ok: true,
      })
    }
  })

  it("refuses every invalid fixture entry", async () => {
    for (const testCase of (await fixture()).invalid) {
      expect({ name: testCase.name, ok: ObservabilityIngestEntrySchema.safeParse(expand(testCase)).success }).toEqual({
        name: testCase.name,
        ok: false,
      })
    }
  })
})

describe("log ingest limits are measured in UTF-8 bytes", () => {
  it("counts bytes, not UTF-16 units", () => {
    expect(utf8ByteLength("é")).toBe(2)
    expect(utf8ByteLength("😀")).toBe(4)
  })

  it("bounds attribute count, key bytes, string bytes and total bytes", () => {
    const { maxAttributes, maxAttributeKeyBytes, maxAttributeStringBytes, maxAttributeBytes } = OBSERVABILITY_LOG_LIMITS
    const keys = (count: number) => Object.fromEntries(Array.from({ length: count }, (_, index) => [`k${index}`, 1]))
    expect(accepts(keys(maxAttributes))).toBe(true)
    expect(accepts(keys(maxAttributes + 1))).toBe(false)
    expect(accepts({ ["k".repeat(maxAttributeKeyBytes)]: 1 })).toBe(true)
    expect(accepts({ ["é".repeat(maxAttributeKeyBytes / 2) + "k"]: 1 })).toBe(false)
    expect(accepts({ note: "y".repeat(maxAttributeStringBytes) })).toBe(true)
    expect(accepts({ note: "é".repeat(maxAttributeStringBytes / 2) + "y" })).toBe(false)
    const wide = Object.fromEntries(
      Array.from({ length: 9 }, (_, index) => [`k${index}`, "z".repeat(maxAttributeStringBytes)]),
    )
    expect(utf8ByteLength(JSON.stringify(wide))).toBeGreaterThan(maxAttributeBytes)
    expect(accepts(wide)).toBe(false)
    expect(accepts({ infinite: Number.POSITIVE_INFINITY })).toBe(false)
  })

  it("takes an RFC 3339 UTC occurredAt and camelCase attribute keys only", () => {
    const parse = (overrides: Record<string, unknown>) =>
      ObservabilityIngestEntrySchema.safeParse(entry(overrides)).success
    expect(parse({ occurredAt: "2026-11-16T00:00:00Z" })).toBe(true)
    expect(parse({ occurredAt: "2026-11-16T10:00:00+10:00" })).toBe(false)
    expect(parse({ occurredAt: "yesterday" })).toBe(false)
    expect(parse({ occurredAt: 1_794_879_000_000 })).toBe(false)
    expect(parse({ timestamp: "2026-11-16T00:00:00Z" })).toBe(false)
    expect(accepts({ requestCount: 1, target: "engine" })).toBe(true)
    expect(accepts({ request_count: 1 })).toBe(false)
    expect(accepts({ "http.status": 200 })).toBe(false)
    expect(accepts({ Status: 200 })).toBe(false)
  })

  it("bounds the correlation identifiers in bytes", () => {
    const over = (max: number) => "é".repeat(max / 2) + "x"
    expect(ObservabilityIngestEntrySchema.safeParse(entry({ requestId: over(128) })).success).toBe(false)
    expect(ObservabilityIngestEntrySchema.safeParse(entry({ traceId: over(64) })).success).toBe(false)
    expect(ObservabilityIngestEntrySchema.safeParse(entry({ sessionId: "s".repeat(255) })).success).toBe(true)
    expect(ObservabilityIngestEntrySchema.safeParse(entry({ sessionId: "s".repeat(256) })).success).toBe(false)
  })
})

describe("log ingest batch", () => {
  it("needs one to maxEntries entries and refuses unknown top-level fields", () => {
    expect(ObservabilityIngestBatchSchema.safeParse({ entries: [] }).success).toBe(false)
    const full = Array.from({ length: OBSERVABILITY_LOG_LIMITS.maxEntries }, () => entry())
    expect(ObservabilityIngestBatchSchema.safeParse({ entries: full }).success).toBe(true)
    expect(ObservabilityIngestBatchSchema.safeParse({ entries: [...full, entry()] }).success).toBe(false)
    expect(
      ObservabilityIngestBatchSchema.safeParse({ entries: [entry()], tenantId: "c0000000-0000-4000-8000-000000000099" })
        .success,
    ).toBe(false)
  })

  it("names the refused entry in the issue path", () => {
    const parsed = ObservabilityIngestBatchSchema.safeParse({ entries: [entry(), entry({ level: "fatal" })] })
    expect(parsed.success).toBe(false)
    expect(parsed.error?.issues[0]?.path).toEqual(["entries", 1, "level"])
  })
})
