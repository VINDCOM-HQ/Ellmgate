import { X509Certificate } from "node:crypto"
import type { TrustedCa } from "../schemas/trusted-ca"

export namespace TrustedCaInspect {
  export type ErrorCode = "invalid" | "not_ca" | "expired" | "not_yet_valid"
  export type Result =
    | { readonly ok: true; readonly summary: TrustedCa.Summary }
    | { readonly ok: false; readonly error: ErrorCode }

  function parse(pem: string): X509Certificate | null {
    try {
      return new X509Certificate(pem)
    } catch {
      return null
    }
  }

  function name(value: string): string {
    return value.split("\n").filter(Boolean).join(", ")
  }

  export function describe(pem: string): TrustedCa.Summary | null {
    const certificate = parse(pem)
    if (!certificate) return null
    const notBefore = new Date(certificate.validFrom)
    const notAfter = new Date(certificate.validTo)
    if (Number.isNaN(notBefore.getTime()) || Number.isNaN(notAfter.getTime())) return null
    return {
      subject: name(certificate.subject),
      issuer: name(certificate.issuer),
      fingerprintSha256: certificate.fingerprint256,
      notBefore: notBefore.toISOString(),
      notAfter: notAfter.toISOString(),
    }
  }

  export function evaluate(pem: string, now: Date = new Date()): Result {
    const certificate = parse(pem)
    const summary = describe(pem)
    if (!certificate || !summary) return { ok: false, error: "invalid" }
    if (!certificate.ca) return { ok: false, error: "not_ca" }
    if (Date.parse(summary.notAfter) <= now.getTime()) return { ok: false, error: "expired" }
    if (Date.parse(summary.notBefore) > now.getTime()) return { ok: false, error: "not_yet_valid" }
    return { ok: true, summary }
  }
}
