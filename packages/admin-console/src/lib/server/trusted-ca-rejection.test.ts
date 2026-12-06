import { describe, expect, test } from "bun:test"
import { createCertificateAuthority, issueLeafCertificate, validFor } from "@vindcom/platform-core/testing/test-pki"
import { TrustedCa } from "@vindcom/platform-core/schemas/trusted-ca"
import { TrustedCaRejected, checkAuthorities } from "./trusted-ca-rejection"

const DAY = 24 * 60 * 60 * 1000

describe("checkAuthorities", () => {
  test("accepts current authorities in canonical form", async () => {
    const authority = await createCertificateAuthority("Bank Inspection Root")
    expect(checkAuthorities([authority.certPem.replaceAll("\n", "\r\n"), authority.certPem])).toEqual({
      ok: true,
      certificates: [authority.certPem],
    })
    expect(checkAuthorities([])).toEqual({ ok: true, certificates: [] })
  })

  test("names the stable code and position of the first unusable certificate", async () => {
    const authority = await createCertificateAuthority("Issuer")
    const leaf = await issueLeafCertificate({
      name: "proxy.corp.example",
      issuer: authority,
      subjectAltNames: [{ type: "dns", value: "proxy.corp.example" }],
      validity: validFor(DAY),
    })
    const expired = await createCertificateAuthority("Old Root", validFor(DAY, new Date(Date.now() - 10 * DAY)))
    const future = await createCertificateAuthority("Future Root", validFor(DAY, new Date(Date.now() + 10 * DAY)))
    const fake = "-----BEGIN CERTIFICATE-----\nQUFBQQ==\n-----END CERTIFICATE-----\n"
    const cases: Array<[string[], TrustedCa.RejectionCode, number | null]> = [
      [[authority.certPem, leaf.certPem], "ca_not_ca", 1],
      [[expired.certPem], "ca_expired", 0],
      [[authority.certPem, future.certPem], "ca_not_yet_valid", 1],
      [["hello"], "ca_unparseable", 0],
      [[fake], "ca_unparseable", 0],
      [[`${authority.certPem}${authority.certPem}`], "ca_unparseable", 0],
      [["A".repeat(TrustedCa.LIMITS.maxPemLength + 1)], "ca_too_large", 0],
      [Array.from({ length: TrustedCa.LIMITS.maxCertificates + 1 }, () => authority.certPem), "ca_too_many", null],
    ]
    for (const [pems, code, index] of cases) {
      expect(checkAuthorities(pems)).toEqual({ ok: false, code, index })
    }
  })

  test("a rejection carries its code and index for the response body", () => {
    const rejected = new TrustedCaRejected("ca_expired", 2)
    expect(rejected.status).toBe(400)
    expect(rejected.code).toBe("ca_expired")
    expect(rejected.details).toEqual({ index: 2 })
  })
})
