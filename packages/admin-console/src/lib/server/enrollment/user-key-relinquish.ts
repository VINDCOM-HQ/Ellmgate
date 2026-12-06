import { EnrollmentProtocol } from "@vindcom/platform-core/enrollment/protocol"
import { UserKeyHeaders } from "@vindcom/platform-core/enrollment/user-key-headers"
import { UserKeyProtocol } from "@vindcom/platform-core/enrollment/user-key-protocol"
import { checkUserKeyProof, type UserKeyProofDeps, type UserKeyRecord } from "./user-key-proof"

export type RelinquishReason = "relinquished" | "idp_refused"

export type RelinquishDeps = {
  readonly findUserKey: (userKeyId: string) => Promise<UserKeyRecord | null>
  readonly proofDeps: (key: UserKeyRecord) => UserKeyProofDeps
  readonly close: (key: UserKeyRecord, reason: RelinquishReason) => Promise<void>
  readonly allow: (userKeyId: string) => Promise<boolean>
}

export type RelinquishOutcome =
  | {
      readonly kind: "relinquished"
      readonly tenantId: string
      readonly response: UserKeyProtocol.RelinquishResult
      readonly changed: boolean
    }
  | { readonly kind: "refused"; readonly status: 401 | 429 | 503; readonly code: string; readonly reason: string }

function refused(reason: string): RelinquishOutcome {
  return { kind: "refused", status: 401, code: EnrollmentProtocol.DEVICE_PROOF_FAILED, reason }
}

export async function relinquishUserKey(
  deps: RelinquishDeps,
  headers: Headers,
  body: UserKeyProtocol.RelinquishRequest,
): Promise<RelinquishOutcome> {
  const read = UserKeyHeaders.readProofHeaders(headers, "relinquish")
  if (read.kind !== "user-key") return refused(read.kind === "absent" ? "absent" : "malformed")
  const key = await deps.findUserKey(read.proof.userKeyId)
  if (!key) return refused("unknown_key")
  const outcome = await checkUserKeyProof(deps.proofDeps(key), {
    proof: read.proof,
    attestation: read.machineAttestation,
    purpose: "relinquish",
    tenantId: key.tenantId,
    bearerHash: "",
  })
  if (outcome.kind === "unavailable") {
    return { kind: "refused", status: 503, code: "device_proof_unavailable", reason: "nonce_store_unavailable" }
  }
  if (outcome.kind !== "verified") return refused(outcome.kind === "invalid" ? outcome.reason : outcome.kind)
  if (!(await deps.allow(key.id))) return { kind: "refused", status: 429, code: "rate_limited", reason: "rate_limited" }
  const changed = key.status === "active"
  if (changed) await deps.close(key, body.reason === "idp_refused" ? "idp_refused" : "relinquished")
  return {
    kind: "relinquished",
    tenantId: key.tenantId,
    response: { state: "revoked", userKeyId: key.id },
    changed,
  }
}
