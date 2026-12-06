import { z } from "zod"
import { ConsoleUrl } from "@vindcom/platform-core/enrollment/console-url"
import { EnrollmentProtocol } from "@vindcom/platform-core/enrollment/protocol"
import { MachineAttestationKey } from "@vindcom/platform-core/enrollment/mak"
import { UserKeyProtocol } from "@vindcom/platform-core/enrollment/user-key-protocol"
import type { ConfigSignature } from "@vindcom/platform-core/security/config-signature"

export const EnrollFailureReason = z.enum([
  "console_misconfigured",
  "origin_mismatch",
  "unknown_token",
  "revoked",
  "expired",
  "exhausted",
  "hourly_cap",
  "bad_proof",
  "replayed_nonce",
  "nonce_store_unavailable",
  "duplicate_device_key",
  "key_unreadable",
  "signing_unavailable",
  "mak_invalid",
  "mak_possession_failed",
  "mak_reused",
  "mak_required",
])
export type EnrollFailureReason = z.infer<typeof EnrollFailureReason>

const UNAVAILABLE: ReadonlySet<EnrollFailureReason> = new Set<EnrollFailureReason>([
  "console_misconfigured",
  "nonce_store_unavailable",
  "signing_unavailable",
])

export function isServerUnavailable(reason: EnrollFailureReason): boolean {
  return UNAVAILABLE.has(reason)
}

export type EnrollmentTokenRecord = {
  readonly id: string
  readonly tenantId: string
  readonly tokenClass: "link" | "bulk" | "bot_replica"
  readonly enrollmentKeyEnc: string
  readonly revoked: boolean
  readonly expiresAt: Date | null
  readonly maxActivations: number
  readonly activationCount: number
  readonly makRequirement: UserKeyProtocol.MakRequirement
}

export type OfferedMak = {
  readonly pub: MachineAttestationKey.PublicKey
  readonly thumbprint: string
  readonly protection: MachineAttestationKey.Protection
}

export type ReportedDevice = {
  readonly hostname: string
  readonly platform: EnrollmentProtocol.Platform
  readonly arch: EnrollmentProtocol.Arch | null
  readonly agentVersion: string | null
}

export type ActivateInput = {
  readonly tokenId: string
  readonly tenantId: string
  readonly deviceKeyPub: string
  readonly deviceKeyThumbprint: string
  readonly reported: ReportedDevice | null
  readonly mak: OfferedMak | null
  readonly clientAddress: string
  readonly now: Date
}

export type ActivateResult =
  | { readonly ok: true; readonly activationId: string; readonly usageAlert?: boolean }
  | {
      readonly ok: false
      readonly reason: Extract<
        EnrollFailureReason,
        "revoked" | "expired" | "exhausted" | "hourly_cap" | "duplicate_device_key" | "unknown_token" | "mak_reused"
      >
    }

export type SignRequest = {
  readonly version: string
  readonly enrollmentId: string
  readonly rawBody: string
  readonly nonce: string
  readonly audience: string
}

export type EnrollmentSigner = {
  readonly key: { readonly kid: string; readonly publicKey: string }
  readonly next?: ConfigSignature.Link
  readonly chain: readonly ConfigSignature.Link[]
  readonly sign: (input: SignRequest) => Promise<string>
}

export type EnrollDeps = {
  readonly canonicalConsoleUrl: () => string | null
  readonly now: () => Date
  readonly findToken: (tokenId: string) => Promise<EnrollmentTokenRecord | null>
  readonly openKey: (token: EnrollmentTokenRecord) => Promise<Uint8Array>
  readonly reserveNonce: (nonce: string) => Promise<boolean>
  readonly makInUse: (thumbprint: string) => Promise<boolean>
  readonly activate: (input: ActivateInput, activationId: string) => Promise<ActivateResult>
  readonly loadSigner: (tenantId: string) => Promise<EnrollmentSigner>
}

export type EnrollContext = { readonly clientAddress: string }

export type EnrollOutcome =
  | {
      readonly ok: true
      readonly tenantId: string
      readonly tokenId: string
      readonly activationId: string
      readonly usageAlert: boolean
      readonly rawBody: string
      readonly signature: string
    }
  | {
      readonly ok: false
      readonly reason: EnrollFailureReason
      readonly tenantId?: string
      readonly tokenId?: string
    }

const DECOY_KEY = crypto.getRandomValues(new Uint8Array(EnrollmentProtocol.KEY_BYTES))

function failure(reason: EnrollFailureReason, token?: EnrollmentTokenRecord): EnrollOutcome {
  return token ? { ok: false, reason, tenantId: token.tenantId, tokenId: token.id } : { ok: false, reason }
}

function statusFailure(token: EnrollmentTokenRecord, now: Date): EnrollFailureReason | null {
  if (token.revoked) return "revoked"
  if (!token.expiresAt || token.expiresAt.getTime() <= now.getTime()) return "expired"
  if (token.activationCount >= token.maxActivations) return "exhausted"
  return null
}

function sameOrigin(presented: string, canonical: string): boolean {
  const result = ConsoleUrl.canonicalise(presented)
  return result.ok && result.url === canonical
}

function reportedDevice(reported: EnrollmentProtocol.Reported | undefined): ReportedDevice | null {
  if (!reported) return null
  return {
    hostname: reported.hostname.toLowerCase(),
    platform: reported.platform,
    arch: reported.arch ?? null,
    agentVersion: reported.agentVersion ?? null,
  }
}

async function openTokenKey(deps: EnrollDeps, token: EnrollmentTokenRecord): Promise<Uint8Array | null> {
  try {
    return await deps.openKey(token)
  } catch {
    return null
  }
}

async function reserve(deps: EnrollDeps, nonce: string): Promise<EnrollFailureReason | null> {
  try {
    return (await deps.reserveNonce(nonce)) ? null : "replayed_nonce"
  } catch {
    return "nonce_store_unavailable"
  }
}

async function loadSigner(deps: EnrollDeps, tenantId: string): Promise<EnrollmentSigner | null> {
  try {
    return await deps.loadSigner(tenantId)
  } catch {
    return null
  }
}

type RespondInput = {
  readonly token: EnrollmentTokenRecord
  readonly key: Uint8Array
  readonly request: UserKeyProtocol.AnyEnrollRequest
  readonly consoleUrl: string
  readonly activationId: string
  readonly thumbprint: string
  readonly mak: OfferedMak | null
  readonly now: Date
}

async function responseBody(signer: EnrollmentSigner, input: RespondInput): Promise<string> {
  const proofInput = {
    enrollmentId: input.activationId,
    deploymentId: input.token.tenantId,
    kid: signer.key.kid,
    nonce: input.request.nonce,
    consoleUrl: input.consoleUrl,
  }
  const common = {
    enrollmentId: input.activationId,
    deploymentId: input.token.tenantId,
    consoleUrl: input.consoleUrl,
    signingKey: { kid: signer.key.kid, publicKey: signer.key.publicKey },
    ...(signer.next ? { next: signer.next } : {}),
    chain: [...signer.chain],
    issuedAt: input.now.toISOString(),
  }
  if (input.request.v === EnrollmentProtocol.VERSION) {
    const serverProof = await EnrollmentProtocol.computeServerProof(input.key, proofInput)
    const body: EnrollmentProtocol.EnrollResponse = { v: EnrollmentProtocol.VERSION, ...common, serverProof }
    return JSON.stringify(EnrollmentProtocol.EnrollResponse.parse(body))
  }
  const makThumbprint = input.mak?.thumbprint ?? null
  const serverProof = await UserKeyProtocol.computeServerProofV2(input.key, { ...proofInput, makThumbprint })
  const body: UserKeyProtocol.EnrollResponseV2 = {
    v: UserKeyProtocol.VERSION_2,
    ...common,
    serverProof,
    makThumbprint,
  }
  return JSON.stringify(UserKeyProtocol.EnrollResponseV2.parse(body))
}

async function signResponse(signer: EnrollmentSigner, input: RespondInput) {
  const rawBody = await responseBody(signer, input)
  const signature = await signer.sign({
    version:
      input.request.v === EnrollmentProtocol.VERSION
        ? EnrollmentProtocol.RESPONSE_VERSION_LABEL
        : UserKeyProtocol.RESPONSE_VERSION_LABEL_ENROLL_V2,
    enrollmentId: input.activationId,
    rawBody,
    nonce: input.request.nonce,
    audience: input.thumbprint,
  })
  return { rawBody, signature }
}

async function offeredMak(request: UserKeyProtocol.AnyEnrollRequest): Promise<OfferedMak | null | "invalid"> {
  if (request.v === EnrollmentProtocol.VERSION || !request.mak) return null
  try {
    const thumbprint = await MachineAttestationKey.thumbprint(request.mak.pub)
    return { pub: request.mak.pub, thumbprint, protection: request.mak.protection }
  } catch {
    return "invalid"
  }
}

function verifyProof(
  key: Uint8Array,
  request: UserKeyProtocol.AnyEnrollRequest,
  consoleUrl: string,
  mak: OfferedMak | null,
): Promise<boolean> {
  const input = { consoleUrl, nonce: request.nonce, deviceKeyPub: request.deviceKeyPub }
  if (request.v === EnrollmentProtocol.VERSION) {
    return EnrollmentProtocol.verifyClientProof(key, input, request.clientProof)
  }
  return UserKeyProtocol.verifyClientProofV2(
    key,
    { ...input, makThumbprint: mak?.thumbprint ?? null, makProtection: mak?.protection ?? null },
    request.clientProof,
  )
}

async function makFailure(
  deps: EnrollDeps,
  request: UserKeyProtocol.AnyEnrollRequest,
  mak: OfferedMak | null,
): Promise<EnrollFailureReason | null> {
  if (!mak || request.v === EnrollmentProtocol.VERSION) return null
  if (!(await UserKeyProtocol.verifyMakPossession(request))) return "mak_possession_failed"
  return (await deps.makInUse(mak.thumbprint)) ? "mak_reused" : null
}

async function verifiedToken(
  deps: EnrollDeps,
  request: UserKeyProtocol.AnyEnrollRequest,
  consoleUrl: string,
  offered: OfferedMak | null | "invalid",
  now: Date,
): Promise<{ readonly token: EnrollmentTokenRecord; readonly key: Uint8Array } | EnrollOutcome> {
  const mak = offered === "invalid" ? null : offered
  const token = await deps.findToken(request.tokenId)
  const refused = token ? statusFailure(token, now) : "unknown_token"
  if (!token || refused) {
    await verifyProof(DECOY_KEY, request, consoleUrl, mak)
    return failure(refused ?? "unknown_token", token ?? undefined)
  }
  const key = await openTokenKey(deps, token)
  if (!key) return failure("key_unreadable", token)
  if (!(await verifyProof(key, request, consoleUrl, mak))) return failure("bad_proof", token)
  if (offered === "invalid") return failure("mak_invalid", token)
  if (!UserKeyProtocol.satisfiesMakRequirement(request, token.makRequirement)) return failure("mak_required", token)
  const makRefusal = await makFailure(deps, request, mak)
  if (makRefusal) return failure(makRefusal, token)
  return { token, key }
}

export async function enroll(
  deps: EnrollDeps,
  request: UserKeyProtocol.AnyEnrollRequest,
  context: EnrollContext,
): Promise<EnrollOutcome> {
  const consoleUrl = deps.canonicalConsoleUrl()
  if (!consoleUrl) return failure("console_misconfigured")
  if (!sameOrigin(request.consoleUrl, consoleUrl)) return failure("origin_mismatch")

  const now = deps.now()
  const offered = await offeredMak(request)
  const verified = await verifiedToken(deps, request, consoleUrl, offered, now)
  if ("ok" in verified) return verified
  const { token, key } = verified
  const mak = offered === "invalid" ? null : offered

  const signer = await loadSigner(deps, token.tenantId)
  if (!signer) return failure("signing_unavailable", token)

  const nonceFailure = await reserve(deps, request.nonce)
  if (nonceFailure) return failure(nonceFailure, token)

  const thumbprint = await EnrollmentProtocol.deviceKeyThumbprint(request.deviceKeyPub)
  const activationId = crypto.randomUUID()
  let signed: Awaited<ReturnType<typeof signResponse>>
  try {
    signed = await signResponse(signer, { token, key, request, consoleUrl, activationId, thumbprint, mak, now })
  } catch {
    return failure("signing_unavailable", token)
  }

  const activated = await deps.activate(
    {
      tokenId: token.id,
      tenantId: token.tenantId,
      deviceKeyPub: request.deviceKeyPub,
      deviceKeyThumbprint: thumbprint,
      reported: reportedDevice(request.reported),
      mak,
      clientAddress: context.clientAddress,
      now,
    },
    activationId,
  )
  if (!activated.ok) return failure(activated.reason, token)
  return {
    ok: true,
    tenantId: token.tenantId,
    tokenId: token.id,
    activationId,
    usageAlert: activated.usageAlert ?? false,
    ...signed,
  }
}
