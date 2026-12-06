import { TrustedCa } from "@vindcom/platform-core/schemas/trusted-ca"
import { TrustedCaInspect } from "@vindcom/platform-core/security/trusted-ca-inspect"
import { ApiError } from "#lib/server/api-utils.ts"

export type AuthorityCheck =
  | { readonly ok: true; readonly certificates: string[] }
  | { readonly ok: false; readonly code: TrustedCa.RejectionCode; readonly index: number | null }

const SHAPE_CODES: Record<TrustedCa.PemErrorCode, TrustedCa.RejectionCode> = {
  invalid: "ca_unparseable",
  multiple: "ca_unparseable",
  length: "ca_too_large",
}

const INSPECT_CODES: Record<TrustedCaInspect.ErrorCode, TrustedCa.RejectionCode> = {
  invalid: "ca_unparseable",
  not_ca: "ca_not_ca",
  expired: "ca_expired",
  not_yet_valid: "ca_not_yet_valid",
}

export class TrustedCaRejected extends ApiError {
  readonly index: number | null

  constructor(code: TrustedCa.RejectionCode, index: number | null) {
    super(400, "Certificate authority rejected", code, { details: { index } })
    this.name = "TrustedCaRejected"
    this.index = index
  }
}

export function checkAuthorities(pems: readonly string[], now: Date = new Date()): AuthorityCheck {
  if (pems.length > TrustedCa.LIMITS.maxCertificates) return { ok: false, code: "ca_too_many", index: null }
  const certificates: string[] = []
  for (const [index, pem] of pems.entries()) {
    const shape = TrustedCa.canonicalisePem(pem)
    if (!shape.ok) return { ok: false, code: SHAPE_CODES[shape.error], index }
    const inspected = TrustedCaInspect.evaluate(shape.value, now)
    if (!inspected.ok) return { ok: false, code: INSPECT_CODES[inspected.error], index }
    if (!certificates.includes(shape.value)) certificates.push(shape.value)
  }
  return { ok: true, certificates }
}

export function requireUsableAuthorities(pems: readonly string[], now: Date = new Date()): string[] {
  const checked = checkAuthorities(pems, now)
  if (!checked.ok) throw new TrustedCaRejected(checked.code, checked.index)
  return checked.certificates
}
