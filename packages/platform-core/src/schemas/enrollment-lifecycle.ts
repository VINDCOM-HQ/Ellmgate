import z from "zod"
import { ConsoleUrl } from "@vindcom/platform-core/enrollment/console-url"
import { StrictJson } from "@vindcom/platform-core/enrollment/strict-json"
import { NetworkProxy } from "@vindcom/platform-core/schemas/network-proxy"
import { TrustedCa } from "@vindcom/platform-core/schemas/trusted-ca"
import { HouseTimestamp } from "@vindcom/platform-core/schemas/house-timestamp"

export namespace EnrollmentLifecycle {
  export const MAX_PINNED_KEYS = 4
  export const MAX_DOCUMENT_BYTES = 64 * 1024

  const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
  const KID_PATTERN = /^k1_[A-Za-z0-9_-]{16}$/
  const PUBLIC_KEY_PATTERN = /^[A-Za-z0-9_-]{43}$/
  const SERVER_PROOF_PATTERN = /^[A-Za-z0-9_-]{43}$/
  const FINGERPRINT_PATTERN = /^[0-9a-f]{32}$/
  const CONSOLE_HOST_PATTERN =
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*|\[[0-9a-f:.]+\])(?::[0-9]{1,5})?$/
  const MAX_CONSOLE_HOST_LENGTH = 260

  export const Uuid = z.string().regex(UUID_PATTERN)
  export const Rfc3339 = HouseTimestamp.Schema.regex(/^[^.]+(\.[0-9]{1,9})?Z$/)
  export const Kid = z.string().regex(KID_PATTERN)
  export const ServerProof = z.string().regex(SERVER_PROOF_PATTERN)
  export const DeploymentFingerprint = z.string().regex(FINGERPRINT_PATTERN)
  export const ConsoleHost = z.string().max(MAX_CONSOLE_HOST_LENGTH).regex(CONSOLE_HOST_PATTERN)

  export const SigningKey = z.strictObject({ kid: Kid, publicKey: z.string().regex(PUBLIC_KEY_PATTERN) })
  export type SigningKey = z.infer<typeof SigningKey>

  export const Source = z.enum(["mdm", "user"])
  export type Source = z.infer<typeof Source>

  export const State = z.enum(["unenrolled", "enrolled", "mismatch", "revoked", "pending"])
  export type State = z.infer<typeof State>

  export const PinnedKeys = z
    .array(SigningKey)
    .min(1)
    .max(MAX_PINNED_KEYS)
    .refine((keys) => new Set(keys.map((key) => key.kid)).size === keys.length, {
      message: "Pinned key ids must be unique",
    })

  export const RecordV2 = z
    .strictObject({
      v: z.literal(2),
      enrollmentId: Uuid,
      deploymentId: Uuid,
      consoleUrl: ConsoleUrl.Canonical,
      signingKey: SigningKey,
      enrolledAt: Rfc3339,
      source: Source,
      serverProof: ServerProof,
    })
    .meta({ ref: "EnrollmentRecordV2" })
  export type RecordV2 = z.infer<typeof RecordV2>

  export const Policy = z
    .strictObject({
      consoleUrl: ConsoleUrl.Input,
      expectedDeploymentId: Uuid.optional(),
      pinnedKeys: PinnedKeys.optional(),
      allowUserEnrollment: z.boolean().default(true),
      allowUserUnenroll: z.boolean().default(true),
      proxyUrl: NetworkProxy.Url.optional(),
      proxyBypass: NetworkProxy.BypassList.optional(),
      trustedCaCertificates: TrustedCa.PemList.optional(),
    })
    .meta({ ref: "EnrollmentPolicy" })
  export type Policy = z.infer<typeof Policy>

  export const UserKeyState = z.enum(["none", "active", "blocked", "cap_reached"])
  export type UserKeyState = z.infer<typeof UserKeyState>
  export const UserKeyBinding = z.enum(["machine_attested", "asserted"])
  export type UserKeyBinding = z.infer<typeof UserKeyBinding>

  export const UserKeyStatus = z
    .strictObject({
      state: UserKeyState,
      binding: UserKeyBinding.optional(),
      attestedAgeSeconds: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
    })
    .refine((status) => (status.state === "active") === (status.binding !== undefined), {
      message: "A binding is reported exactly for an active user key",
    })
    .refine((status) => status.attestedAgeSeconds === undefined || status.binding === "machine_attested", {
      message: "An attestation age is reported only for a machine-attested user key",
    })
    .meta({ ref: "EnrollmentUserKeyStatus" })
  export type UserKeyStatus = z.infer<typeof UserKeyStatus>

  export const MachineDeviceKeyState = z.enum(["present", "absent", "unavailable"])
  export type MachineDeviceKeyState = z.infer<typeof MachineDeviceKeyState>
  export const MachineAttestationState = z.enum(["none", "registered", "pending", "unsupported"])
  export type MachineAttestationState = z.infer<typeof MachineAttestationState>
  export const MachineAttestationProtection = z.enum(["tpm", "software"])
  export type MachineAttestationProtection = z.infer<typeof MachineAttestationProtection>
  export const MachineUserKeysState = z.enum(["present", "absent"])
  export type MachineUserKeysState = z.infer<typeof MachineUserKeysState>

  const KEYED_ATTESTATION_STATES: ReadonlySet<MachineAttestationState> = new Set(["registered", "pending"])

  export const MachineAttestationStatus = z
    .strictObject({
      state: MachineAttestationState,
      protection: MachineAttestationProtection.optional(),
    })
    .refine((status) => KEYED_ATTESTATION_STATES.has(status.state) === (status.protection !== undefined), {
      message: "A protection is reported exactly for a registered or pending machine attestation key",
    })
    .meta({ ref: "EnrollmentMachineAttestationStatus" })
  export type MachineAttestationStatus = z.infer<typeof MachineAttestationStatus>

  export const MachineStatus = z
    .strictObject({
      deviceKey: MachineDeviceKeyState,
      attestation: MachineAttestationStatus,
      userKeys: MachineUserKeysState,
    })
    .meta({ ref: "EnrollmentMachineStatus" })
  export type MachineStatus = z.infer<typeof MachineStatus>

  export const Status = z
    .strictObject({
      state: State,
      consoleHost: ConsoleHost.optional(),
      consoleUrl: ConsoleUrl.Canonical.optional(),
      deploymentFingerprint: DeploymentFingerprint.optional(),
      enrollmentId: Uuid.optional(),
      enrolledAt: Rfc3339.optional(),
      source: Source.optional(),
      kid: Kid.optional(),
      recoveryKid: Kid.optional(),
      userKey: UserKeyStatus.optional(),
      machine: MachineStatus.optional(),
    })
    .meta({ ref: "EnrollmentStatus" })
  export type Status = z.infer<typeof Status>

  export type DocumentResult<T> =
    | { readonly success: true; readonly data: T }
    | { readonly success: false; readonly error: string }

  export function parseDocument<T extends z.ZodType>(schema: T, text: string): DocumentResult<z.infer<T>> {
    const parsed = StrictJson.parse(text, MAX_DOCUMENT_BYTES)
    if (!parsed.ok) return { success: false, error: parsed.violation }
    const result = schema.safeParse(parsed.value)
    return result.success ? { success: true, data: result.data } : { success: false, error: "schema" }
  }
}
