import z from "zod"
import { StrictJson } from "@vindcom/platform-core/enrollment/strict-json"
import { ConfigSignature } from "@vindcom/platform-core/security/config-signature"

export namespace DeploymentRecovery {
  export const SHEET_TYPE = "ellmgate.recovery-key"
  export const SHEET_DOMAIN = "ellmgate.recovery-key-sheet.v1"
  export const RESTORE_REQUEST_TYPE = "ellmgate.dr-restore-request"
  export const RESTORE_FILE_TYPE = "ellmgate.dr-restore"
  export const MAX_DOCUMENT_BYTES = 16 * 1024
  export const IDP_TYPES = ["entra", "oidc", "okta", "auth0", "keycloak", "google"] as const

  const PKCS8_ED25519_PREFIX = Uint8Array.from([
    0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20,
  ])
  const PKCS8_LENGTH = 48
  const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/

  export type SheetFailure = "malformed" | "checksum" | "key-mismatch"
  export type RecoveryFailure = "deployment-mismatch" | "invalid-subject" | "invalid-sheet"

  export class RecoveryError extends Error {
    constructor(readonly reason: RecoveryFailure) {
      super(`Recovery operation refused: ${reason}`)
      this.name = "DeploymentRecoveryError"
    }
  }

  export const DeploymentId = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
  const StrictPublicKey = z.strictObject(ConfigSignature.PublicKey.shape)
  const StrictLink = z.strictObject(ConfigSignature.Link.shape)
  const PrivateKey = z.string().regex(/^[A-Za-z0-9_-]{64}$/)
  const Checksum = z.string().regex(/^[0-9a-f]{4}(-[0-9a-f]{4}){3}$/)
  const BoundedText = (max: number) =>
    z
      .string()
      .min(1)
      .max(max)
      .refine((value) => !CONTROL_CHARACTERS.test(value) && value.trim() === value)

  export const Sheet = z.strictObject({
    type: z.literal(SHEET_TYPE),
    v: z.literal(1),
    deploymentId: DeploymentId,
    kid: ConfigSignature.Kid,
    publicKey: ConfigSignature.PublicKeyB64,
    privateKey: PrivateKey,
    createdAt: z.iso.datetime(),
    checksum: Checksum,
  })
  export type Sheet = z.infer<typeof Sheet>

  export const RestoreRequest = z.strictObject({
    type: z.literal(RESTORE_REQUEST_TYPE),
    v: z.literal(1),
    deploymentId: DeploymentId,
    recovery: StrictPublicKey,
    signingKey: StrictPublicKey,
  })
  export type RestoreRequest = z.infer<typeof RestoreRequest>

  const LocalDirectory = z.strictObject({ idpType: z.literal("local") })
  const SsoDirectory = z
    .strictObject({
      idpType: z.enum(IDP_TYPES),
      directoryId: BoundedText(512),
      adminGroups: z.array(BoundedText(256)).max(32),
      adminSubject: BoundedText(256).optional(),
    })
    .refine((value) => value.adminGroups.length > 0 || value.adminSubject !== undefined, {
      message: "an SSO restore needs at least one administrator group or subject",
    })
  export const Directory = z.union([LocalDirectory, SsoDirectory])
  export type Directory = z.infer<typeof Directory>

  export const RestoreFile = z.strictObject({
    type: z.literal(RESTORE_FILE_TYPE),
    v: z.literal(1),
    deploymentId: DeploymentId,
    recovery: StrictPublicKey,
    endorsement: StrictLink.optional(),
    directory: Directory.optional(),
  })
  export type RestoreFile = z.infer<typeof RestoreFile>

  export type DocumentResult<T> = { success: true; data: T } | { success: false; error: string }

  function parseDocument<T extends z.ZodType>(schema: T, text: string): DocumentResult<z.infer<T>> {
    const parsed = StrictJson.parse(text, MAX_DOCUMENT_BYTES)
    if (!parsed.ok) return { success: false, error: parsed.violation }
    const result = schema.safeParse(parsed.value)
    return result.success ? { success: true, data: result.data } : { success: false, error: "schema" }
  }

  export function parseRestoreRequest(text: string): DocumentResult<RestoreRequest> {
    return parseDocument(RestoreRequest, text)
  }

  export function parseRestoreFile(text: string): DocumentResult<RestoreFile> {
    return parseDocument(RestoreFile, text)
  }

  function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
    const copy = new Uint8Array(bytes.byteLength)
    copy.set(bytes)
    return copy.buffer
  }

  export async function checksum(
    fields: Pick<Sheet, "deploymentId" | "kid" | "publicKey" | "privateKey">,
  ): Promise<string> {
    const text = [SHEET_DOMAIN, fields.deploymentId, fields.kid, fields.publicKey, fields.privateKey].join("\n")
    const digest = await ConfigSignature.sha256Hex(text)
    return [0, 4, 8, 12].map((offset) => digest.slice(offset, offset + 4)).join("-")
  }

  function isEd25519Pkcs8(raw: Uint8Array): boolean {
    return raw.length === PKCS8_LENGTH && PKCS8_ED25519_PREFIX.every((byte, index) => raw[index] === byte)
  }

  async function publicKeyFromPrivate(privateKey: string): Promise<string | null> {
    const raw = ConfigSignature.base64UrlDecode(privateKey)
    if (!raw || !isEd25519Pkcs8(raw)) return null
    try {
      const key = await crypto.subtle.importKey("pkcs8", toArrayBuffer(raw), { name: "Ed25519" }, true, ["sign"])
      const jwk = (await crypto.subtle.exportKey("jwk", key)) as { x?: unknown }
      return typeof jwk.x === "string" ? jwk.x : null
    } catch {
      return null
    }
  }

  export async function generateSheet(deploymentId: string, now: Date = new Date()): Promise<Sheet> {
    if (!DeploymentId.safeParse(deploymentId).success) throw new RecoveryError("deployment-mismatch")
    const pair = await ConfigSignature.generateKeyPair()
    const fields = { deploymentId, kid: pair.kid, publicKey: pair.publicKey, privateKey: pair.privateKeyPkcs8 }
    return {
      type: SHEET_TYPE,
      v: 1,
      ...fields,
      createdAt: now.toISOString(),
      checksum: await checksum(fields),
    }
  }

  export type ParsedSheet = { ok: true; sheet: Sheet } | { ok: false; reason: SheetFailure }

  export async function parseSheet(text: string): Promise<ParsedSheet> {
    const parsed = parseDocument(Sheet, text)
    if (!parsed.success) return { ok: false, reason: "malformed" }
    const sheet = parsed.data
    if ((await checksum(sheet)) !== sheet.checksum) return { ok: false, reason: "checksum" }
    const derived = await publicKeyFromPrivate(sheet.privateKey)
    if (derived !== sheet.publicKey) return { ok: false, reason: "key-mismatch" }
    if ((await ConfigSignature.deriveKid(sheet.publicKey)) !== sheet.kid) return { ok: false, reason: "key-mismatch" }
    return { ok: true, sheet }
  }

  export function publicKeyOf(sheet: Pick<Sheet, "kid" | "publicKey">): ConfigSignature.PublicKey {
    return { kid: sheet.kid, publicKey: sheet.publicKey }
  }

  export function printable(sheet: Sheet): string {
    return [
      "Ellmgate deployment recovery key",
      "Store this offline. Anyone holding it can endorse a console for this deployment.",
      "",
      `Deployment ID:   ${sheet.deploymentId}`,
      `Recovery key ID: ${sheet.kid}`,
      `Public key:      ${sheet.publicKey}`,
      `Private key:     ${sheet.privateKey}`,
      `Created:         ${sheet.createdAt}`,
      `Checksum:        ${sheet.checksum}`,
      "",
    ].join("\n")
  }

  async function subjectIsValid(subject: ConfigSignature.PublicKey, recoveryKid: string): Promise<boolean> {
    if (!StrictPublicKey.safeParse(subject).success) return false
    if (subject.kid === recoveryKid) return false
    return (await ConfigSignature.deriveKid(subject.publicKey)) === subject.kid
  }

  async function signWithSheet(
    sheet: Sheet,
    domain: ConfigSignature.LinkDomain,
    subject: ConfigSignature.PublicKey,
  ): Promise<ConfigSignature.Link> {
    if ((await publicKeyFromPrivate(sheet.privateKey)) !== sheet.publicKey) throw new RecoveryError("invalid-sheet")
    return ConfigSignature.endorse({
      endorserKey: await ConfigSignature.importPrivateKey(sheet.privateKey),
      endorserKid: sheet.kid,
      tenantId: sheet.deploymentId,
      subject,
      domain,
    })
  }

  export async function endorseSigningKey(input: {
    readonly sheet: Sheet
    readonly deploymentId: string
    readonly subject: ConfigSignature.PublicKey
  }): Promise<ConfigSignature.Link> {
    if (input.deploymentId !== input.sheet.deploymentId) throw new RecoveryError("deployment-mismatch")
    if (!(await subjectIsValid(input.subject, input.sheet.kid))) throw new RecoveryError("invalid-subject")
    return signWithSheet(input.sheet, "recovery", { kid: input.subject.kid, publicKey: input.subject.publicKey })
  }

  export async function rotate(sheet: Sheet): Promise<{ sheet: Sheet; link: ConfigSignature.Link }> {
    const next = await generateSheet(sheet.deploymentId)
    const link = await signWithSheet(sheet, "recovery-rotation", publicKeyOf(next))
    return { sheet: next, link }
  }

  async function verifyFrom(
    domain: ConfigSignature.LinkDomain,
    input: {
      readonly deploymentId: string
      readonly current: ConfigSignature.PublicKey
      readonly link: ConfigSignature.Link
    },
  ): Promise<boolean> {
    if (input.link.endorsedBy !== input.current.kid || input.link.kid === input.current.kid) return false
    if ((await ConfigSignature.deriveKid(input.current.publicKey)) !== input.current.kid) return false
    return ConfigSignature.verifyLink(domain, input.deploymentId, input.link, input.current.publicKey)
  }

  export function verifyRotation(input: {
    readonly deploymentId: string
    readonly current: ConfigSignature.PublicKey
    readonly link: ConfigSignature.Link
  }): Promise<boolean> {
    return verifyFrom("recovery-rotation", input)
  }

  export function verifyEndorsement(input: {
    readonly deploymentId: string
    readonly current: ConfigSignature.PublicKey
    readonly link: ConfigSignature.Link
  }): Promise<boolean> {
    return verifyFrom("recovery", input)
  }
}
