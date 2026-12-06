import { describe, expect, test } from "bun:test"
import path from "path"
import z from "zod"
import { materialiseCredentialUrls } from "../testing/credential-fixtures"
import { EnrollmentLifecycle } from "./enrollment-lifecycle"

const FIXTURES = path.join(import.meta.dir, "../../test/fixtures/enrollment")

const FixtureFile = z.strictObject({
  valid: z.array(
    z.strictObject({
      name: z.string(),
      value: z.unknown().transform(materialiseCredentialUrls),
      expected: z.unknown().optional(),
    }),
  ),
  invalid: z.array(z.strictObject({ name: z.string(), value: z.unknown().transform(materialiseCredentialUrls) })),
})

async function load(name: string) {
  return FixtureFile.parse(await Bun.file(path.join(FIXTURES, name)).json())
}

const suites: ReadonlyArray<{ readonly file: string; readonly schema: z.ZodType }> = [
  { file: "enrollment-record-v2.json", schema: EnrollmentLifecycle.RecordV2 },
  { file: "enrollment-policy.json", schema: EnrollmentLifecycle.Policy },
  { file: "enrollment-status.json", schema: EnrollmentLifecycle.Status },
]

for (const suite of suites) {
  const fixtures = await load(suite.file)
  describe(suite.file, () => {
    for (const entry of fixtures.valid) {
      test(`accepts ${entry.name}`, () => {
        const parsed = suite.schema.safeParse(entry.value)
        expect(parsed.success).toBe(true)
        expect(parsed.data).toEqual(entry.expected ?? entry.value)
      })
    }
    for (const entry of fixtures.invalid) {
      test(`rejects ${entry.name}`, () => {
        expect(suite.schema.safeParse(entry.value).success).toBe(false)
      })
    }
  })
}

describe("EnrollmentLifecycle.Policy", () => {
  test("a policy containing a token is rejected", async () => {
    const fixtures = await load("enrollment-policy.json")
    const tokenCases = fixtures.invalid.filter((entry) => JSON.stringify(entry.value).includes('"token"'))
    expect(tokenCases.length).toBeGreaterThan(0)
    for (const entry of tokenCases) {
      expect(EnrollmentLifecycle.Policy.safeParse(entry.value).success).toBe(false)
    }
  })
})

describe("EnrollmentLifecycle.Rfc3339", () => {
  test("accepts leap days and rejects impossible dates and offsets", () => {
    expect(EnrollmentLifecycle.Rfc3339.safeParse("2028-02-29T00:00:00Z").success).toBe(true)
    expect(EnrollmentLifecycle.Rfc3339.safeParse("2026-02-29T00:00:00Z").success).toBe(false)
    expect(EnrollmentLifecycle.Rfc3339.safeParse("2026-13-01T00:00:00Z").success).toBe(false)
    expect(EnrollmentLifecycle.Rfc3339.safeParse("2026-01-01T24:00:00Z").success).toBe(false)
    expect(EnrollmentLifecycle.Rfc3339.safeParse("2026-01-01T00:00:00+24:00").success).toBe(false)
    expect(EnrollmentLifecycle.Rfc3339.safeParse("2026-01-01T00:00:00.1234567891Z").success).toBe(false)
    expect(EnrollmentLifecycle.Rfc3339.safeParse("2026-01-01T10:00:00+10:00").success).toBe(false)
    expect(EnrollmentLifecycle.Rfc3339.safeParse("2026-01-01T00:00:00+00:00").success).toBe(false)
    expect(EnrollmentLifecycle.Rfc3339.safeParse("2026-01-01T00:00:00.123456789Z").success).toBe(true)
  })
})

describe("EnrollmentLifecycle.parseDocument", () => {
  const Document = z.strictObject({
    name: z.string(),
    schema: z.enum(["record", "policy", "status"]),
    text: z.string(),
    valid: z.boolean(),
  })
  const schemas = {
    record: EnrollmentLifecycle.RecordV2,
    policy: EnrollmentLifecycle.Policy,
    status: EnrollmentLifecycle.Status,
  }

  test("matches the shared raw document fixtures", async () => {
    const documents = z.array(Document).parse(await Bun.file(path.join(FIXTURES, "enrollment-documents.json")).json())
    expect(documents.length).toBeGreaterThan(0)
    for (const document of documents) {
      const result = EnrollmentLifecycle.parseDocument(schemas[document.schema], document.text)
      expect([document.name, result.success]).toEqual([document.name, document.valid])
    }
  })

  test("rejects documents larger than the size cap and malformed JSON", () => {
    const padding = " ".repeat(EnrollmentLifecycle.MAX_DOCUMENT_BYTES)
    expect(
      EnrollmentLifecycle.parseDocument(EnrollmentLifecycle.Status, `{"state":"unenrolled"}${padding}`).success,
    ).toBe(false)
    expect(EnrollmentLifecycle.parseDocument(EnrollmentLifecycle.Status, `{"state":`).success).toBe(false)
  })
})
