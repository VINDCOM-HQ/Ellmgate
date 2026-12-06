import { EnrollmentProtocol } from "@vindcom/platform-core/enrollment/protocol"
import type { MachineAttestationKey } from "@vindcom/platform-core/enrollment/mak"
import { UserKeyDocuments } from "@vindcom/platform-core/enrollment/user-key-documents"
import { UserKeyProtocol } from "@vindcom/platform-core/enrollment/user-key-protocol"
import { issueDeviceCert } from "./device-cert"
import type { UserKeyPolicy } from "./user-key-policy"
import type { UserKeySigner } from "./user-key-signing"
import { withinProofWindow } from "./proof-window"
import { BOT_REPLICA_SCOPE } from "./fleet-scope"

export type RegisterActivation = {
  readonly id: string
  readonly tenantId: string
  readonly status: "active" | "revoked" | "unenrolled"
  readonly deviceKeyThumbprint: string
  readonly makPub: MachineAttestationKey.PublicKey | null
  readonly revokedAt: Date | null
  readonly scope: "machine" | "user" | "bot_replica" | null
}

export type PersistUser =
  | { readonly kind: "existing"; readonly id: string }
  | { readonly kind: "provision"; readonly subject: string; readonly email: string }

export type PersistInput = {
  readonly tenantId: string
  readonly activationId: string
  readonly user: PersistUser
  readonly osAccount: string
  readonly keyPub: string
  readonly keyThumbprint: string
  readonly binding: UserKeyProtocol.Binding
  readonly attestedAt: Date | null
  readonly platform: string | null
  readonly agentVersion: string | null
  readonly capDefault: number
  readonly clientAddress: string
  readonly now: Date
}

export type PersistRefusal =
  | "cap_reached"
  | "blocked"
  | "key_reused"
  | "activation_inactive"
  | "suspended"
  | "user_limit"
  | "busy"

export type PersistResult =
  | { readonly ok: true; readonly userKeyId: string; readonly supersedes: string | null; readonly userId: string }
  | { readonly ok: false; readonly reason: PersistRefusal }

export type RegisterDeps = {
  readonly now: () => Date
  readonly canonicalConsoleUrl: () => string | null
  readonly findActivation: (enrollmentId: string) => Promise<RegisterActivation | null>
  readonly isBlocked: (activationId: string, userId: string) => Promise<boolean>
  readonly thumbprintInUse: (thumbprint: string) => Promise<boolean>
  readonly reserveNonce: (enrollmentId: string, nonce: string) => Promise<boolean>
  readonly loadSigner: (tenantId: string) => Promise<UserKeySigner>
  readonly loadPolicy: (tenantId: string) => Promise<UserKeyPolicy>
  readonly persist: (input: PersistInput) => Promise<PersistResult>
  readonly allowTargets: (input: {
    readonly subject: string
    readonly enrollmentId: string
    readonly attested: boolean
  }) => Promise<boolean>
}

export type RegisterCaller = {
  readonly tenantId: string
  readonly subject: string
  readonly user: PersistUser
  readonly bearer: string
  readonly clientAddress: string
}

export type RegisterFailure =
  | "console_misconfigured"
  | "stale"
  | "console_mismatch"
  | "unknown_activation"
  | "foreign_tenant"
  | "unenrolled"
  | "bad_proof"
  | "bad_cosign"
  | "mak_absent"
  | "key_reused"
  | "replayed_nonce"
  | "nonce_store_unavailable"
  | "signing_unavailable"
  | "rate_limited"
  | PersistRefusal

export type RegisterOutcome =
  | {
      readonly kind: "registered"
      readonly userKeyId: string
      readonly activationId: string
      readonly binding: UserKeyProtocol.Binding
      readonly supersedes: string | null
      readonly keyThumbprint: string
      readonly rawBody: string
      readonly signature: string
    }
  | {
      readonly kind: "revoked"
      readonly activationId: string
      readonly keyThumbprint: string
      readonly rawBody: string
      readonly signature: string
    }
  | {
      readonly kind: "refused"
      readonly status: 401 | 403 | 409 | 429 | 503
      readonly reason: RegisterFailure
      readonly activationTenantId: string | null
      readonly activationId: string | null
      readonly keyThumbprint: string
    }

const STATUS: Readonly<Record<RegisterFailure, 401 | 403 | 409 | 429 | 503>> = {
  rate_limited: 429,
  console_misconfigured: 503,
  nonce_store_unavailable: 503,
  signing_unavailable: 503,
  busy: 503,
  blocked: 403,
  suspended: 403,
  cap_reached: 409,
  user_limit: 409,
  stale: 401,
  console_mismatch: 401,
  unknown_activation: 401,
  foreign_tenant: 401,
  unenrolled: 401,
  bad_proof: 401,
  bad_cosign: 401,
  mak_absent: 401,
  key_reused: 401,
  replayed_nonce: 401,
  activation_inactive: 401,
}

type Context = { readonly thumbprint: string; readonly activation: RegisterActivation | null }

function refused(reason: RegisterFailure, context: Context): RegisterOutcome {
  const owned = context.activation && reason !== "foreign_tenant" ? context.activation : null
  return {
    kind: "refused",
    status: STATUS[reason],
    reason,
    activationTenantId: owned?.tenantId ?? null,
    activationId: owned?.id ?? null,
    keyThumbprint: context.thumbprint,
  }
}

export const registrationNoticeKeyId = UserKeyProtocol.registrationNoticeKeyId

async function machineNotice(
  signer: UserKeySigner,
  activation: RegisterActivation,
  request: UserKeyProtocol.RegisterRequest,
  thumbprint: string,
  now: Date,
): Promise<RegisterOutcome> {
  const userKeyId = await registrationNoticeKeyId(thumbprint)
  const notice: UserKeyDocuments.RevocationNoticeV2 = {
    v: UserKeyProtocol.VERSION_2,
    code: EnrollmentProtocol.ENROLLMENT_REVOKED,
    scope: "machine",
    enrollment: { state: "revoked", enrollmentId: activation.id },
    userKeyId,
    reregister: false,
    revokedAt: (activation.revokedAt ?? now).toISOString(),
  }
  const rawBody = JSON.stringify(UserKeyDocuments.RevocationNoticeV2.parse(notice))
  const signature = await signer.signRevocationV2({ userKeyId, nonce: request.nonce, audience: thumbprint, rawBody })
  return { kind: "revoked", activationId: activation.id, keyThumbprint: thumbprint, rawBody, signature }
}

type Binding = { readonly binding: UserKeyProtocol.Binding } | { readonly failure: RegisterFailure }

async function bindingFor(
  activation: RegisterActivation,
  request: UserKeyProtocol.RegisterRequest,
  ath: string,
): Promise<Binding> {
  if (request.makCosign === undefined) return { binding: "asserted" }
  if (!activation.makPub) return { failure: "mak_absent" }
  const valid = await UserKeyProtocol.verifyMakCosign(activation.makPub, request, ath)
  return valid ? { binding: "machine_attested" } : { failure: "bad_cosign" }
}

async function loadSigning(
  deps: RegisterDeps,
  tenantId: string,
): Promise<{ readonly signer: UserKeySigner; readonly policy: UserKeyPolicy } | null> {
  try {
    const [signer, policy] = await Promise.all([deps.loadSigner(tenantId), deps.loadPolicy(tenantId)])
    return { signer, policy }
  } catch {
    return null
  }
}

async function reserve(deps: RegisterDeps, request: UserKeyProtocol.RegisterRequest): Promise<RegisterFailure | null> {
  try {
    return (await deps.reserveNonce(request.enrollmentId, request.nonce)) ? null : "replayed_nonce"
  } catch {
    return "nonce_store_unavailable"
  }
}

type Checked = {
  readonly activation: RegisterActivation
  readonly ath: string
}

async function checkActivation(
  deps: RegisterDeps,
  request: UserKeyProtocol.RegisterRequest,
  caller: RegisterCaller,
  thumbprint: string,
): Promise<Checked | RegisterOutcome> {
  const canonical = deps.canonicalConsoleUrl()
  if (!canonical) return refused("console_misconfigured", { thumbprint, activation: null })
  if (!withinProofWindow(request.ts, deps.now())) return refused("stale", { thumbprint, activation: null })
  if (request.consoleUrl !== canonical) return refused("console_mismatch", { thumbprint, activation: null })
  const activation = await deps.findActivation(request.enrollmentId)
  if (!activation || activation.scope === BOT_REPLICA_SCOPE) {
    return refused("unknown_activation", { thumbprint, activation: null })
  }
  const context = { thumbprint, activation }
  if (activation.tenantId !== caller.tenantId) return refused("foreign_tenant", context)
  if (activation.status === "unenrolled") return refused("unenrolled", context)
  const ath = await UserKeyProtocol.ath(caller.bearer)
  if (!(await UserKeyProtocol.verifyRegisterProof(request, ath))) return refused("bad_proof", context)
  return { activation, ath }
}

export async function registerUserKey(
  deps: RegisterDeps,
  request: UserKeyProtocol.RegisterRequest,
  caller: RegisterCaller,
): Promise<RegisterOutcome> {
  const thumbprint = await UserKeyProtocol.userKeyThumbprint(request.userKeyPub)
  const checked = await checkActivation(deps, request, caller, thumbprint)
  if ("kind" in checked) return checked
  const { activation, ath } = checked
  const context = { thumbprint, activation }
  const now = deps.now()

  const signing = await loadSigning(deps, activation.tenantId)
  if (activation.status === "revoked") {
    return signing
      ? machineNotice(signing.signer, activation, request, thumbprint, now)
      : refused("signing_unavailable", context)
  }
  const binding = await bindingFor(activation, request, ath)
  if ("failure" in binding) return refused(binding.failure, context)
  const allowed = await deps.allowTargets({
    subject: caller.subject,
    enrollmentId: activation.id,
    attested: binding.binding === "machine_attested",
  })
  if (!allowed) return refused("rate_limited", context)
  if (caller.user.kind === "existing" && (await deps.isBlocked(activation.id, caller.user.id))) {
    return refused("blocked", context)
  }
  if (await deps.thumbprintInUse(thumbprint)) return refused("key_reused", context)
  if (!signing) return refused("signing_unavailable", context)
  const nonceFailure = await reserve(deps, request)
  if (nonceFailure) return refused(nonceFailure, context)

  const attestedAt = binding.binding === "machine_attested" ? now : null
  const persisted = await deps.persist({
    tenantId: activation.tenantId,
    activationId: activation.id,
    user: caller.user,
    osAccount: request.osAccount,
    keyPub: request.userKeyPub,
    keyThumbprint: thumbprint,
    binding: binding.binding,
    attestedAt,
    platform: request.reported?.platform ?? null,
    agentVersion: request.reported?.agentVersion ?? null,
    capDefault: signing.policy.userKeyCapDefault,
    clientAddress: caller.clientAddress,
    now,
  })
  if (!persisted.ok) return refused(persisted.reason, context)

  const cert = await issueDeviceCert(signing.signer, {
    subject: persisted.userId,
    now,
    attestationMaxAgeHours: signing.policy.attestationMaxAgeHours,
    cert: {
      userKeyId: persisted.userKeyId,
      userKeyPub: request.userKeyPub,
      userKeyThumbprint: thumbprint,
      enrollmentId: activation.id,
      deviceKeyThumbprint: activation.deviceKeyThumbprint,
      binding: binding.binding,
      attestedAt,
    },
  })
  const body: UserKeyProtocol.RegisterResponse = {
    v: EnrollmentProtocol.VERSION,
    userKeyId: persisted.userKeyId,
    enrollmentId: activation.id,
    binding: binding.binding,
    attestedAt: attestedAt ? new Date(Math.floor(attestedAt.getTime() / 1000) * 1000).toISOString() : null,
    supersedes: persisted.supersedes,
    deviceCert: cert.ref,
    issuedAt: now.toISOString(),
  }
  const rawBody = JSON.stringify(UserKeyProtocol.RegisterResponse.parse(body))
  const signature = await signing.signer.signRegistration({
    userKeyId: persisted.userKeyId,
    nonce: request.nonce,
    audience: thumbprint,
    rawBody,
  })
  return {
    kind: "registered",
    userKeyId: persisted.userKeyId,
    activationId: activation.id,
    binding: binding.binding,
    supersedes: persisted.supersedes,
    keyThumbprint: thumbprint,
    rawBody,
    signature,
  }
}
