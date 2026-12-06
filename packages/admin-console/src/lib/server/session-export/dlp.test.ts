import { describe, expect, mock, test } from "bun:test"

const passthrough = { scan: () => ({ found: false, matches: [] }), redact: (text: string) => text }

const FULL_RULES = [
  { raw: "state=xy", marker: "state=[REDACTED:url_query_secret]", kind: "url_query_secret" },
  { raw: "Tr0ub4dor&3", marker: "[REDACTED:assigned_password]", kind: "assigned_password" },
] as const

const fullRedact = (text: string) =>
  FULL_RULES.reduce<{ text: string; counts: Record<string, number> }>(
    (state, rule) =>
      state.text.includes(rule.raw)
        ? { text: state.text.replaceAll(rule.raw, rule.marker), counts: { ...state.counts, [rule.kind]: 1 } }
        : state,
    { text, counts: {} },
  )

mock.module("#lib/server/enterprise-loader.ts", () => ({
  loadEnterpriseScanners: async () => ({
    PiiDetector: passthrough,
    PciDetector: passthrough,
    RedactionScanner: { TYPES: ["url_query_secret"], scan: () => [], redact: fullRedact },
  }),
}))

mock.module("#db", () => ({
  db: () => {
    throw new Error("no database in this test")
  },
}))

const { communitySecretScanner, composeScanners, loadEnterpriseScanner } = await import("./dlp")

const TEXT = "see https://idp.example/cb?state=xy and DB_PASSWORD=Tr0ub4dor&3"

describe("session export scanner layering", () => {
  test("the Community floor runs first and the Enterprise RedactionScanner then redacts what it adds", async () => {
    const enterprise = await loadEnterpriseScanner("tenant-1", "redact")
    expect(enterprise).not.toBeNull()
    const scanner = composeScanners([communitySecretScanner("redact"), enterprise ?? communitySecretScanner("redact")])
    const result = scanner(TEXT)
    expect(result.text).not.toContain("Tr0ub4dor")
    expect(result.text).toContain("state=[REDACTED:url_query_secret]")
    expect(result.counts).toEqual({ assigned_password: 1, url_query_secret: 1 })
    expect(result.blockedBy).toEqual([])
  })

  test("block handling reports secrets found only by the Enterprise RedactionScanner", async () => {
    const enterprise = await loadEnterpriseScanner("tenant-1", "block")
    const result = (enterprise ?? communitySecretScanner("block"))("only state=xy here")
    expect(result.text).toBe("only state=xy here")
    expect(result.blockedBy).toEqual(["secrets"])
  })

  test("block handling counts each secret once and reports secrets once across the floor and Enterprise layers", async () => {
    const enterprise = await loadEnterpriseScanner("tenant-1", "block")
    const scanner = composeScanners([communitySecretScanner("block"), enterprise ?? communitySecretScanner("block")])
    const result = scanner("key DB_PASSWORD=Tr0ub4dor&3 and state=xy")
    expect(result.text).toBe("key DB_PASSWORD=Tr0ub4dor&3 and state=xy")
    expect(result.counts).toEqual({ assigned_password: 1, url_query_secret: 1 })
    expect(result.blockedBy).toEqual(["secrets"])
  })

  test("the Enterprise layer does not recount a secret the floor already reported", async () => {
    const enterprise = await loadEnterpriseScanner("tenant-1", "block")
    const result = (enterprise ?? communitySecretScanner("block"))("only DB_PASSWORD=Tr0ub4dor&3 here")
    expect(result.counts).toEqual({})
    expect(result.blockedBy).toEqual([])
  })

  test("the Community floor alone keeps short query values it does not cover", () => {
    const result = communitySecretScanner("redact")("only state=xy here")
    expect(result).toEqual({ text: "only state=xy here", counts: {}, blockedBy: [] })
  })
})
