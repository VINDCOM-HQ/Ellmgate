import { TrustedCa } from "@vindcom/platform-core/schemas/trusted-ca"

export type AddResult =
  | { readonly ok: true; readonly certificates: readonly string[] }
  | { readonly ok: false; readonly message: string }

const MESSAGES: Record<TrustedCa.PemErrorCode, string> = {
  invalid: "Paste one PEM certificate that starts with -----BEGIN CERTIFICATE-----.",
  multiple: "Paste one certificate at a time.",
  length: "That certificate is too long.",
}

export function addCertificate(current: readonly string[], text: string): AddResult {
  if (text.trim() === "") return { ok: false, message: "Paste one PEM certificate." }
  if (current.length >= TrustedCa.LIMITS.maxCertificates) {
    return { ok: false, message: `At most ${TrustedCa.LIMITS.maxCertificates} certificate authorities can be trusted.` }
  }
  const result = TrustedCa.canonicalisePem(text)
  if (!result.ok) return { ok: false, message: MESSAGES[result.error] }
  if (current.includes(result.value)) return { ok: false, message: "That certificate is already in the list." }
  return { ok: true, certificates: [...current, result.value] }
}

export function removeCertificate(current: readonly string[], index: number): string[] {
  return current.filter((_, position) => position !== index)
}

const REFUSAL_TEXT: Record<Exclude<TrustedCa.RejectionCode, "ca_too_many">, string> = {
  ca_unparseable: "is not a readable PEM certificate.",
  ca_too_large: "is too large.",
  ca_not_ca: "is not a certificate authority (CA:true).",
  ca_expired: "has expired.",
  ca_not_yet_valid: "is not valid yet.",
}

export function rejectionMessage(body: unknown): string | null {
  const parsed = TrustedCa.Rejection.safeParse(body)
  if (!parsed.success) return null
  if (parsed.data.code === "ca_too_many") {
    return `At most ${TrustedCa.LIMITS.maxCertificates} certificate authorities can be trusted.`
  }
  return `Certificate ${(parsed.data.index ?? 0) + 1} ${REFUSAL_TEXT[parsed.data.code]}`
}
