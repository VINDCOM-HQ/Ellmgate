import "reflect-metadata"
import { describe, expect, test } from "bun:test"
import { createCertificateAuthority, issueLeafCertificate, validFor } from "../testing/test-pki"
import { TrustedCaInspect } from "./trusted-ca-inspect"

const DAY = 24 * 60 * 60 * 1000

describe("TrustedCaInspect", () => {
  test("accepts a current certificate authority and summarises it", async () => {
    const ca = await createCertificateAuthority("Bank Inspection Root")
    const result = TrustedCaInspect.evaluate(ca.certPem)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.summary.subject).toContain("CN=Bank Inspection Root")
    expect(result.summary.issuer).toContain("CN=Bank Inspection Root")
    expect(result.summary.fingerprintSha256).toMatch(/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/)
    expect(Date.parse(result.summary.notAfter)).toBeGreaterThan(Date.now())
  })

  test("refuses a leaf certificate", async () => {
    const ca = await createCertificateAuthority("Issuer")
    const leaf = await issueLeafCertificate({
      name: "proxy.corp.example",
      issuer: ca,
      subjectAltNames: [{ type: "dns", value: "proxy.corp.example" }],
      validity: validFor(DAY),
    })
    expect(TrustedCaInspect.evaluate(leaf.certPem)).toEqual({ ok: false, error: "not_ca" })
  })

  test("refuses an expired or not yet valid authority", async () => {
    const expired = await createCertificateAuthority("Old Root", validFor(DAY, new Date(Date.now() - 10 * DAY)))
    const future = await createCertificateAuthority("Future Root", validFor(DAY, new Date(Date.now() + 10 * DAY)))
    expect(TrustedCaInspect.evaluate(expired.certPem)).toEqual({ ok: false, error: "expired" })
    expect(TrustedCaInspect.evaluate(future.certPem)).toEqual({ ok: false, error: "not_yet_valid" })
  })

  test("describes a stored authority even after it expired", async () => {
    const expired = await createCertificateAuthority("Old Root", validFor(DAY, new Date(Date.now() - 10 * DAY)))
    const summary = TrustedCaInspect.describe(expired.certPem)
    expect(summary?.subject).toContain("CN=Old Root")
    expect(TrustedCaInspect.describe("not a certificate")).toBeNull()
  })

  test("refuses text that is not a certificate", () => {
    const garbage = `-----BEGIN CERTIFICATE-----\n${btoa("not a certificate at all")}\n-----END CERTIFICATE-----\n`
    expect(TrustedCaInspect.evaluate(garbage)).toEqual({ ok: false, error: "invalid" })
  })
})
