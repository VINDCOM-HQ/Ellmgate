import { describe, expect, mock, test } from "bun:test"

const fullRedact = (text: string) => {
  const replaced = text.replaceAll("code=ab", "code=[REDACTED:url_query_secret]")
  return { text: replaced, counts: replaced === text ? {} : { url_query_secret: 1 } }
}

const passthrough = { scan: () => ({ found: false, matches: [] }), redact: (text: string) => text }

mock.module("./enterprise-loader", () => ({
  enterpriseScannersLoaded: () => true,
  getLoadedEnterpriseScanners: () => ({
    SecretsDetector: passthrough,
    PiiDetector: passthrough,
    RedactionScanner: { TYPES: ["url_query_secret"], scan: () => [], redact: fullRedact },
  }),
}))

const { activeTextRedactor } = await import("./observability-redaction")
const { sanitizeErrorText } = await import("./safe-error")

describe("Enterprise RedactionScanner layering over the Community floor", () => {
  const text = "callback https://idp.example/cb?code=ab with DB_PASSWORD=Tr0ub4dor&3"

  test("activeTextRedactor runs the floor and then the Enterprise RedactionScanner", () => {
    const redacted = activeTextRedactor()(text)
    expect(redacted).toContain("[REDACTED:assigned_password]")
    expect(redacted).toContain("code=[REDACTED:url_query_secret]")
  })

  test("sanitizeErrorText applies the loaded RedactionScanner after the floor", () => {
    const redacted = sanitizeErrorText(text)
    expect(redacted).not.toContain("Tr0ub4dor")
    expect(redacted).toContain("code=[REDACTED:url_query_secret]")
  })
})
