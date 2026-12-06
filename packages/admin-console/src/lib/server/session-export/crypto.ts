import { z } from "zod"
import { encodeSealedFieldAad } from "#lib/server/sealed-fields.ts"
import type { SealedFieldFamily } from "#lib/server/sealed-field-families.ts"
import type { TenantKeyRing } from "#lib/server/tenant-dek.ts"
import { openTenantValue, sealTenantValue } from "#lib/server/tenant-seal.ts"

export const SEALED_PURPOSE = "session-export"
export const NO_CONTENT_DIGEST = "none"

export type SealContext = {
  readonly tenantId: string
  readonly exportId: string
  readonly ownerUserId: string
  readonly formatVersion: number
  readonly contentSha256: string | null
}

type SealedField = "content" | "title"

const FAMILY: Readonly<Record<SealedField, SealedFieldFamily>> = {
  title: "session_export.title",
  content: "session_export.content",
}

const SealedPayload = z.strictObject({ value: z.string() })

export class SessionExportSealError extends Error {
  constructor() {
    super("Session export content could not be opened")
    this.name = "SessionExportSealError"
  }
}

export function sealAad(context: SealContext, field: SealedField): Uint8Array {
  return encodeSealedFieldAad({
    tenant: context.tenantId,
    export_id: context.exportId,
    owner_user_id: context.ownerUserId,
    purpose: SEALED_PURPOSE,
    format_version: String(context.formatVersion),
    content_sha256: context.contentSha256 ?? NO_CONTENT_DIGEST,
    field,
  })
}

async function seal(value: string, context: SealContext, field: SealedField, ring?: TenantKeyRing): Promise<string> {
  return sealTenantValue(FAMILY[field], context.tenantId, { value }, { aad: sealAad(context, field), ring })
}

async function open(
  ciphertext: string,
  context: SealContext,
  field: SealedField,
  ring?: TenantKeyRing,
): Promise<string> {
  try {
    const payload = await openTenantValue<unknown>(FAMILY[field], context.tenantId, ciphertext, {
      aad: sealAad(context, field),
      ring,
    })
    return SealedPayload.parse(payload).value
  } catch {
    throw new SessionExportSealError()
  }
}

export async function sealExport(
  context: SealContext,
  title: string,
  canonicalContent: string | null,
  ring?: TenantKeyRing,
): Promise<{ titleEnc: string; contentEnc: string | null }> {
  const [titleEnc, contentEnc] = await Promise.all([
    seal(title, context, "title", ring),
    canonicalContent === null ? Promise.resolve(null) : seal(canonicalContent, context, "content", ring),
  ])
  return { titleEnc, contentEnc }
}

export async function openTitle(ciphertext: string, context: SealContext, ring?: TenantKeyRing): Promise<string> {
  return open(ciphertext, context, "title", ring)
}

export async function openContent(ciphertext: string, context: SealContext, ring?: TenantKeyRing): Promise<string> {
  return open(ciphertext, context, "content", ring)
}
