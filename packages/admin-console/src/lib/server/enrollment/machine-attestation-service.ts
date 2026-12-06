import { EnrollmentProtocol } from "@vindcom/platform-core/enrollment/protocol"
import { MachineAttestationKey } from "@vindcom/platform-core/enrollment/mak"
import { UserKeyProtocol } from "@vindcom/platform-core/enrollment/user-key-protocol"
import type { DeviceActivation, DeviceProofOutcome } from "./device-proof"
import { revocationNotice, type RevocationSigner } from "./enforcement"
import type { UserKeySigner } from "./user-key-signing"

export type AttestPersistInput = {
  readonly tenantId: string
  readonly activationId: string
  readonly makPub: MachineAttestationKey.PublicKey
  readonly makThumbprint: string
  readonly protection: MachineAttestationKey.Protection
  readonly replace: boolean
  readonly clientAddress: string
  readonly now: Date
}

export type AttestPersistResult =
  | { readonly ok: true; readonly registeredAt: Date; readonly replaced: boolean }
  | { readonly ok: false; readonly reason: "mak_already_registered" | "mak_reused" | "activation_inactive" }

export type AttestDeps = {
  readonly now: () => Date
  readonly canonicalConsoleUrl: () => string | null
  readonly checkProof: (headers: Headers) => Promise<DeviceProofOutcome>
  readonly makInUseElsewhere: (thumbprint: string, activationId: string) => Promise<boolean>
  readonly loadSigner: (tenantId: string) => Promise<UserKeySigner>
  readonly persist: (input: AttestPersistInput) => Promise<AttestPersistResult>
  readonly signRevocation: RevocationSigner
  readonly allow: (enrollmentId: string) => Promise<boolean>
}

export type AttestFailure =
  | "device_proof"
  | "proof_store_unavailable"
  | "unenrolled"
  | "console_misconfigured"
  | "mak_possession_failed"
  | "authorisation_failed"
  | "mak_reused"
  | "mak_already_registered"
  | "activation_inactive"
  | "signing_unavailable"
  | "rate_limited"

export type AttestOutcome =
  | {
      readonly kind: "attested"
      readonly activationId: string
      readonly tenantId: string
      readonly makThumbprint: string
      readonly replaced: boolean
      readonly rawBody: string
      readonly signature: string
    }
  | { readonly kind: "respond"; readonly response: Response }
  | {
      readonly kind: "refused"
      readonly status: 401 | 409 | 429 | 503
      readonly code: string
      readonly reason: AttestFailure
      readonly detail?: string
    }

const CODES: Readonly<Record<AttestFailure, { readonly status: 401 | 409 | 429 | 503; readonly code: string }>> = {
  rate_limited: { status: 429, code: "rate_limited" },
  device_proof: { status: 401, code: EnrollmentProtocol.DEVICE_PROOF_FAILED },
  unenrolled: { status: 401, code: EnrollmentProtocol.DEVICE_PROOF_FAILED },
  proof_store_unavailable: { status: 503, code: "device_proof_unavailable" },
  console_misconfigured: { status: 503, code: "machine_attestation_unavailable" },
  signing_unavailable: { status: 503, code: "machine_attestation_unavailable" },
  mak_possession_failed: { status: 401, code: "machine_attestation_failed" },
  authorisation_failed: { status: 401, code: "machine_attestation_failed" },
  mak_reused: { status: 401, code: "machine_attestation_failed" },
  activation_inactive: { status: 401, code: "machine_attestation_failed" },
  mak_already_registered: { status: 409, code: "mak_already_registered" },
}

function refused(reason: AttestFailure, detail?: string): AttestOutcome {
  return { kind: "refused", ...CODES[reason], reason, ...(detail ? { detail } : {}) }
}

type Verified = { readonly activation: DeviceActivation; readonly nonce: string }

async function verifiedActivation(deps: AttestDeps, headers: Headers): Promise<Verified | AttestOutcome> {
  const outcome = await deps.checkProof(headers)
  if (outcome.kind === "unavailable") return refused("proof_store_unavailable")
  if (outcome.kind === "absent") return refused("device_proof", "absent")
  if (outcome.kind === "invalid") return refused("device_proof", outcome.reason)
  if (outcome.activation.status === "revoked") {
    return {
      kind: "respond",
      response: await revocationNotice(outcome.activation, outcome.proof.nonce, deps.signRevocation),
    }
  }
  if (outcome.activation.status === "unenrolled") return refused("unenrolled")
  return { activation: outcome.activation, nonce: outcome.proof.nonce }
}

async function makFailure(
  request: UserKeyProtocol.MachineAttestationRequest,
  context: { readonly consoleUrl: string; readonly activation: DeviceActivation; readonly nonce: string },
  makThumbprint: string,
): Promise<AttestFailure | null> {
  const possession = await UserKeyProtocol.verifyMakAttest(request, {
    consoleUrl: context.consoleUrl,
    enrollmentId: context.activation.id,
    proofNonce: context.nonce,
    deviceKeyThumbprint: context.activation.deviceKeyThumbprint,
    makThumbprint,
  })
  if (!possession) return "mak_possession_failed"
  const authorised = await UserKeyProtocol.verifyMakAttestAuthorisation(context.activation.deviceKeyPub, request, {
    consoleUrl: context.consoleUrl,
    enrollmentId: context.activation.id,
    proofNonce: context.nonce,
  })
  return authorised ? null : "authorisation_failed"
}

async function signer(deps: AttestDeps, tenantId: string): Promise<UserKeySigner | null> {
  try {
    return await deps.loadSigner(tenantId)
  } catch {
    return null
  }
}

export async function attestMachine(
  deps: AttestDeps,
  headers: Headers,
  request: UserKeyProtocol.MachineAttestationRequest,
  clientAddress = "unknown",
): Promise<AttestOutcome> {
  const verified = await verifiedActivation(deps, headers)
  if ("kind" in verified) return verified
  const { activation, nonce } = verified
  if (!(await deps.allow(activation.id))) return refused("rate_limited")
  const consoleUrl = deps.canonicalConsoleUrl()
  if (!consoleUrl) return refused("console_misconfigured")
  const makThumbprint = await MachineAttestationKey.thumbprint(request.mak.pub)
  const failure = await makFailure(request, { consoleUrl, activation, nonce }, makThumbprint)
  if (failure) return refused(failure)
  if (await deps.makInUseElsewhere(makThumbprint, activation.id)) return refused("mak_reused")
  const loaded = await signer(deps, activation.tenantId)
  if (!loaded) return refused("signing_unavailable")

  const persisted = await deps.persist({
    tenantId: activation.tenantId,
    activationId: activation.id,
    makPub: request.mak.pub,
    makThumbprint,
    protection: request.mak.protection,
    replace: request.replace === true,
    clientAddress,
    now: deps.now(),
  })
  if (!persisted.ok) return refused(persisted.reason)

  const body: UserKeyProtocol.MachineAttestationResponse = {
    v: EnrollmentProtocol.VERSION,
    enrollmentId: activation.id,
    makThumbprint,
    registeredAt: persisted.registeredAt.toISOString(),
  }
  const rawBody = JSON.stringify(UserKeyProtocol.MachineAttestationResponse.parse(body))
  const signature = await loaded.signMachineAttestation({
    enrollmentId: activation.id,
    nonce,
    audience: activation.deviceKeyThumbprint,
    rawBody,
  })
  return {
    kind: "attested",
    activationId: activation.id,
    tenantId: activation.tenantId,
    makThumbprint,
    replaced: persisted.replaced,
    rawBody,
    signature,
  }
}
