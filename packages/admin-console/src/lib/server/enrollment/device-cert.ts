import { UserKeyDocuments } from "@vindcom/platform-core/enrollment/user-key-documents"
import { UserKeyProtocol } from "@vindcom/platform-core/enrollment/user-key-protocol"
import type { UserKeySigner } from "./user-key-signing"

const HOUR_SECONDS = 3600

export type CertifiedKey = {
  readonly userKeyId: string
  readonly userKeyPub: string
  readonly userKeyThumbprint: string
  readonly enrollmentId: string
  readonly deviceKeyThumbprint: string
  readonly binding: UserKeyDocuments.CertBinding
  readonly attestedAt: Date | null
}

export type CertificateWindow = {
  readonly binding: UserKeyDocuments.CertBinding
  readonly attestedAt: Date | null
  readonly notAfterSeconds: number
}

export function attestationFresh(attestedAt: Date | null, now: Date, maxAgeHours: number): boolean {
  if (!attestedAt) return false
  return now.getTime() - attestedAt.getTime() < maxAgeHours * HOUR_SECONDS * 1000
}

export function certificateWindow(input: {
  readonly now: Date
  readonly binding: UserKeyDocuments.CertBinding
  readonly attestedAt: Date | null
  readonly attestationMaxAgeHours: number
}): CertificateWindow {
  const iat = Math.floor(input.now.getTime() / 1000)
  const fullHour = iat + UserKeyProtocol.DEVICE_CERT_TTL_SECONDS
  if (input.binding !== "machine_attested") {
    return { binding: input.binding, attestedAt: null, notAfterSeconds: fullHour }
  }
  if (!input.attestedAt || !attestationFresh(input.attestedAt, input.now, input.attestationMaxAgeHours)) {
    return { binding: "asserted", attestedAt: null, notAfterSeconds: fullHour }
  }
  const staleAt = Math.floor(input.attestedAt.getTime() / 1000) + input.attestationMaxAgeHours * HOUR_SECONDS
  return { binding: "machine_attested", attestedAt: input.attestedAt, notAfterSeconds: Math.min(fullHour, staleAt) }
}

export type IssuedDeviceCert = { readonly ref: UserKeyProtocol.DeviceCertRef; readonly header: string }

function rfc3339(date: Date): string {
  return new Date(Math.floor(date.getTime() / 1000) * 1000).toISOString()
}

export async function issueDeviceCert(
  signer: UserKeySigner,
  input: {
    readonly subject: string
    readonly now: Date
    readonly attestationMaxAgeHours: number
    readonly cert: CertifiedKey
  },
): Promise<IssuedDeviceCert> {
  const window = certificateWindow({
    now: input.now,
    binding: input.cert.binding,
    attestedAt: input.cert.attestedAt,
    attestationMaxAgeHours: input.attestationMaxAgeHours,
  })
  const iat = Math.floor(input.now.getTime() / 1000)
  const body: UserKeyDocuments.DeviceCert = {
    v: 1,
    userKeyId: input.cert.userKeyId,
    userKeyPub: input.cert.userKeyPub,
    userKeyThumbprint: input.cert.userKeyThumbprint,
    enrollmentId: input.cert.enrollmentId,
    deviceKeyThumbprint: input.cert.deviceKeyThumbprint,
    binding: window.binding,
    attestedAt: window.attestedAt ? rfc3339(window.attestedAt) : null,
    notAfter: new Date(window.notAfterSeconds * 1000).toISOString(),
  }
  const rawBody = JSON.stringify(UserKeyDocuments.DeviceCert.parse(body))
  const signature = await signer.signDeviceCert({
    subject: input.subject,
    rawBody,
    ttlSeconds: Math.max(1, window.notAfterSeconds - iat),
  })
  const header = UserKeyDocuments.deviceCertHeader(rawBody, signature)
  const [encodedBody] = header.split(".")
  return { ref: { body: encodedBody ?? "", signature }, header }
}
