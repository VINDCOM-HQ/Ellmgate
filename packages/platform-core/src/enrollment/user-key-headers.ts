import { EnrollmentProtocol } from "@vindcom/platform-core/enrollment/protocol"
import { MachineAttestationKey } from "@vindcom/platform-core/enrollment/mak"
import { UserKeyProtocol } from "@vindcom/platform-core/enrollment/user-key-protocol"
import { ConfigSignature } from "@vindcom/platform-core/security/config-signature"

export namespace UserKeyHeaders {
  export const HEADERS = {
    ...EnrollmentProtocol.HEADERS,
    userKeyId: "x-ellmgate-user-key-id",
    machineAttestation: "x-ellmgate-machine-attestation",
    deviceCert: "x-ellmgate-device-cert",
    deviceAssertion: "x-ellmgate-device-assertion",
  } as const

  type Purpose = EnrollmentProtocol.DeviceProofPurpose
  export type ProofKind = "device" | "user-key"

  export const DEVICE_PURPOSES: readonly Purpose[] = [
    "heartbeat",
    "unenroll",
    "bootstrap",
    "config",
    "audit",
    "logs",
    "packs",
    "attest",
    "agent_heartbeat",
    "agent_policy",
    "agent_inventory",
  ]
  export const USER_KEY_PURPOSES: readonly Purpose[] = [
    "heartbeat",
    "bootstrap",
    "config",
    "audit",
    "logs",
    "packs",
    "relinquish",
  ]
  export const MACHINE_ATTESTATION_PURPOSE: Purpose = "heartbeat"

  const TIMESTAMP = /^(?:0|[1-9][0-9]{0,15})$/
  const PROOF_HEADERS = [
    HEADERS.enrollmentId,
    HEADERS.userKeyId,
    HEADERS.timestamp,
    HEADERS.nonce,
    HEADERS.signature,
    HEADERS.machineAttestation,
  ] as const

  export function acceptsPurpose(kind: ProofKind, purpose: Purpose): boolean {
    return (kind === "device" ? DEVICE_PURPOSES : USER_KEY_PURPOSES).includes(purpose)
  }

  export type ProofHeaders =
    | { readonly kind: "absent" }
    | { readonly kind: "malformed" }
    | { readonly kind: "device"; readonly proof: EnrollmentProtocol.DeviceProof }
    | {
        readonly kind: "user-key"
        readonly proof: UserKeyProtocol.UserKeyProof
        readonly machineAttestation: string | null
      }

  const MALFORMED: ProofHeaders = { kind: "malformed" }

  function readDevice(headers: Headers, purpose: Purpose): ProofHeaders {
    if (!acceptsPurpose("device", purpose)) return MALFORMED
    const device = EnrollmentProtocol.readDeviceProofHeaders(headers)
    return device.kind === "present" ? { kind: "device", proof: device.proof } : MALFORMED
  }

  function readUserKey(headers: Headers, purpose: Purpose, attestation: string | null): ProofHeaders {
    if (!acceptsPurpose("user-key", purpose)) return MALFORMED
    if (attestation !== null && purpose !== MACHINE_ATTESTATION_PURPOSE) return MALFORMED
    if (attestation !== null && !MachineAttestationKey.Signature.safeParse(attestation).success) return MALFORMED
    const ts = headers.get(HEADERS.timestamp)
    if (ts === null || !TIMESTAMP.test(ts)) return MALFORMED
    const parsed = UserKeyProtocol.UserKeyProof.safeParse({
      enrollmentId: headers.get(HEADERS.enrollmentId),
      userKeyId: headers.get(HEADERS.userKeyId),
      ts: Number(ts),
      nonce: headers.get(HEADERS.nonce),
      signature: headers.get(HEADERS.signature),
    })
    return parsed.success ? { kind: "user-key", proof: parsed.data, machineAttestation: attestation } : MALFORMED
  }

  export function readProofHeaders(headers: Headers, purpose: Purpose): ProofHeaders {
    if (PROOF_HEADERS.every((name) => headers.get(name) === null)) return { kind: "absent" }
    const attestation = headers.get(HEADERS.machineAttestation)
    if (headers.get(HEADERS.userKeyId) !== null) return readUserKey(headers, purpose, attestation)
    if (attestation !== null) return MALFORMED
    return readDevice(headers, purpose)
  }

  export function bearerHashFits(purpose: Purpose, bearerHash: string): boolean {
    return purpose === "relinquish" ? bearerHash === "" : UserKeyProtocol.isBearerHash(bearerHash)
  }

  export function userKeyProofMessage(
    purpose: Purpose,
    proof: UserKeyProtocol.UnsignedUserKeyProof,
    bearerHash: string,
  ): string {
    return EnrollmentProtocol.joinFields([
      UserKeyProtocol.USER_KEY_PROOF_DOMAIN,
      purpose,
      proof.enrollmentId,
      proof.userKeyId,
      String(proof.ts),
      proof.nonce,
      bearerHash,
    ])
  }

  export async function signUserKeyProof(
    privateKey: ConfigSignature.SigningKey,
    purpose: Purpose,
    proof: UserKeyProtocol.UnsignedUserKeyProof,
    bearerHash: string,
  ): Promise<UserKeyProtocol.UserKeyProof> {
    if (!acceptsPurpose("user-key", purpose)) throw new Error("User-key proofs do not carry this purpose")
    if (!bearerHashFits(purpose, bearerHash)) throw new Error("The bearer hash does not fit the proof purpose")
    const signature = await EnrollmentProtocol.signEd25519(privateKey, userKeyProofMessage(purpose, proof, bearerHash))
    return { ...proof, signature }
  }

  export function verifyUserKeyProof(
    userKeyPub: string,
    purpose: Purpose,
    proof: UserKeyProtocol.UserKeyProof,
    bearerHash: string,
  ): Promise<boolean> {
    if (!acceptsPurpose("user-key", purpose) || !bearerHashFits(purpose, bearerHash)) return Promise.resolve(false)
    return EnrollmentProtocol.verifyEd25519(
      userKeyPub,
      proof.signature,
      userKeyProofMessage(purpose, proof, bearerHash),
    )
  }

  export function makHeartbeatMessage(proof: UserKeyProtocol.UnsignedUserKeyProof, bearerHash: string): string {
    return EnrollmentProtocol.joinFields([
      UserKeyProtocol.MAK_HEARTBEAT_DOMAIN,
      proof.enrollmentId,
      proof.userKeyId,
      String(proof.ts),
      proof.nonce,
      bearerHash,
    ])
  }

  export function signMakHeartbeat(
    privateKey: ConfigSignature.SigningKey,
    proof: UserKeyProtocol.UnsignedUserKeyProof,
    bearerHash: string,
  ): Promise<string> {
    if (!UserKeyProtocol.isBearerHash(bearerHash)) return Promise.reject(new Error("A bearer hash (ath) is required"))
    return MachineAttestationKey.sign(privateKey, makHeartbeatMessage(proof, bearerHash))
  }

  export function verifyMakHeartbeat(
    mak: MachineAttestationKey.PublicKey,
    proof: UserKeyProtocol.UnsignedUserKeyProof,
    bearerHash: string,
    signature: string,
  ): Promise<boolean> {
    if (!UserKeyProtocol.isBearerHash(bearerHash)) return Promise.resolve(false)
    return MachineAttestationKey.verify(mak, signature, makHeartbeatMessage(proof, bearerHash))
  }

  export function userKeyProofHeaders(
    proof: UserKeyProtocol.UserKeyProof,
    machineAttestation: string | null,
  ): Record<string, string> {
    return {
      [HEADERS.enrollmentId]: proof.enrollmentId,
      [HEADERS.userKeyId]: proof.userKeyId,
      [HEADERS.timestamp]: String(proof.ts),
      [HEADERS.nonce]: proof.nonce,
      [HEADERS.signature]: proof.signature,
      ...(machineAttestation === null ? {} : { [HEADERS.machineAttestation]: machineAttestation }),
    }
  }
}
