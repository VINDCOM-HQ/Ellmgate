import { describe, expect, it } from "bun:test"
import {
  auditChainCanonical,
  auditChainRowHash,
  auditGenesisHash,
  auditSignatureContent,
  type AuditChainRow,
} from "./audit-integrity"

const TENANT = "a0000000-0000-4000-8000-000000000001"

const row: AuditChainRow = {
  chainSeq: "7",
  prevHash: "a".repeat(64),
  id: "c0000000-0000-4000-8000-000000000001",
  tenantId: TENANT,
  actorId: "b0000000-0000-4000-8000-000000000001",
  actorEmail: "admin@example.com",
  action: "update",
  resource: "branding",
  resourceId: null,
  detailsText: '{"after": {"appName": "Café"}}',
  ipAddress: "203.0.113.7",
  createdAtText: "2026-10-08T01:02:03.456789Z",
  signature: null,
  signedAt: null,
}

describe("audit chain canonical form", () => {
  it("length-prefixes fields by UTF-8 bytes and marks nulls distinctly from empty strings", () => {
    const canonical = auditChainCanonical(row)
    expect(canonical.startsWith("ellmgate-audit-chain-v1\n1:7")).toBe(true)
    expect(canonical).toContain(`${Buffer.byteLength(row.detailsText ?? "", "utf8")}:${row.detailsText}`)
    expect(auditChainCanonical({ ...row, actorEmail: "" })).not.toBe(auditChainCanonical({ ...row, actorEmail: null }))
  })

  it("cannot be confused by moving characters between adjacent fields", () => {
    const shifted = { ...row, action: "updat", resource: "ebranding" }
    expect(auditChainRowHash(shifted)).not.toBe(auditChainRowHash(row))
  })

  it("changes the hash when any covered field changes", () => {
    const base = auditChainRowHash(row)
    for (const change of [
      { chainSeq: "8" },
      { prevHash: "b".repeat(64) },
      { detailsText: '{"after": {"appName": "Cafe"}}' },
      { createdAtText: "2026-10-08T01:02:03.456788Z" },
      { signature: "00" },
    ]) {
      expect(auditChainRowHash({ ...row, ...change })).not.toBe(base)
    }
  })

  it("derives a stable per-tenant genesis hash", () => {
    expect(auditGenesisHash(TENANT)).toMatch(/^[0-9a-f]{64}$/)
    expect(auditGenesisHash(TENANT)).toBe(auditGenesisHash(TENANT))
    expect(auditGenesisHash("a0000000-0000-4000-8000-0000000000ff")).not.toBe(auditGenesisHash(TENANT))
  })
})

describe("audit signature content", () => {
  const input = {
    tenantId: TENANT,
    actorId: "b0000000-0000-4000-8000-000000000001",
    action: "update",
    resource: "branding",
    resourceId: null,
    details: { status: 200, method: "PUT", after: { b: 1, a: 2 } },
    ipAddress: "203.0.113.7",
    signedAt: "2026-10-08T01:02:03.456Z",
  }

  it("is independent of key order so it survives a JSONB round trip", () => {
    const reordered = { ...input, details: { after: { a: 2, b: 1 }, method: "PUT", status: 200 } }
    expect(auditSignatureContent(reordered)).toBe(auditSignatureContent(input))
  })

  it("normalises values the way the stored JSON does", () => {
    const withUndefined = { ...input, details: { ...input.details, dropped: undefined, at: new Date(0) } }
    expect(auditSignatureContent(withUndefined)).toContain('"at":"1970-01-01T00:00:00.000Z"')
    expect(auditSignatureContent(withUndefined)).not.toContain("dropped")
  })

  it("binds the signed timestamp", () => {
    expect(auditSignatureContent({ ...input, signedAt: "2026-10-08T01:02:03.457Z" })).not.toBe(
      auditSignatureContent(input),
    )
  })
})
