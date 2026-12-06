import crypto from "node:crypto"
import {
  b64u,
  sha256,
  hmacSha256,
  range,
  join,
  without,
  toBuf32,
  mod,
  P256,
  der,
  p256Key,
  ecThumbprint,
  ED,
  edDecode,
  edAcceptable,
  edEncodeY,
} from "./math.mjs"

export const PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex")
export function ed25519(seed) {
  const key = crypto.createPrivateKey({ key: Buffer.concat([PKCS8_PREFIX, seed]), format: "der", type: "pkcs8" })
  const pub = crypto.createPublicKey(key).export({ format: "jwk" }).x
  return { pub, seedHex: seed.toString("hex"), sign: (message) => b64u(crypto.sign(null, Buffer.from(message), key)) }
}
export const okpThumbprintInput = (x) => `{"crv":"Ed25519","kty":"OKP","x":"${x}"}`
export const okpThumbprint = (x) => b64u(sha256(okpThumbprintInput(x)))

export const CONSOLE = "https://console.example.com"
export const DEPLOYMENT = "11111111-1111-4111-8111-111111111111"
export const FOREIGN_DEPLOYMENT = "22222222-2222-4222-8222-222222222222"
export const ENROLLMENT = "6f1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f"
export const OTHER_ENROLLMENT = "0d9e8f7a-6b5c-4d3e-8f2a-1b0c9d8e7f6a"
export const USER_KEY_ID = "7a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d"
export const SUPERSEDED_ID = "5c4b3a29-1807-4f6e-9d5c-4b3a29180706"
export const SUBJECT = "a1b2c3d4-0000-4000-8000-00000000a001"
export const TOKEN_ID = "3b7d2f64-0c1e-4a8b-9d5f-6e2a1c4b8f90"
export const SECRET = range(0, 32)
export const ENROLL_NONCE = b64u(range(0x60, 16))
export const PROOF_NONCE = b64u(range(0x70, 16))
export const REGISTER_NONCE = b64u(range(0x80, 16))
export const ASSERTION_NONCE = b64u(range(0x90, 16))
export const OS_ACCOUNT_SALT = b64u(range(0xe0, 32))
export const TS = 1800000000
export const NOW = 1800000005
export const ISSUED_AT = "2027-01-15T08:00:00.000Z"
export const MAK_KEY_NAME = "Ellmgate-MAK-0123456789abcdef-89abcdef"
export const BEARER = "test-bearer-user-a-0001"
export const OTHER_BEARER = "test-bearer-user-b-0002"
export const OS_PRINCIPAL = "S-1-5-21-1004336348-1177238915-682003330-1001"

export const K = Buffer.from(crypto.hkdfSync("sha256", SECRET, Buffer.alloc(0), Buffer.from("ellmgate-enrol-v1"), 32))
export const hmacK = (message) => b64u(hmacSha256(K, message))

export const device = ed25519(range(0x20, 32))
export const deviceThumbprint = okpThumbprint(device.pub)
export const configSeed = range(0x40, 32)
export const config = ed25519(configSeed)
export const kidOf = (pub) => "k1_" + b64u(sha256(Buffer.from(pub, "base64url")).subarray(0, 12))
export const configKid = kidOf(config.pub)
export const other = ed25519(Buffer.alloc(32, 5))
export const otherKid = kidOf(other.pub)
export const user = ed25519(range(0x60, 32))
export const userThumbprint = okpThumbprint(user.pub)
export const userB = ed25519(range(0x80, 32))
export const userBThumbprint = okpThumbprint(userB.pub)
export const mak = p256Key(range(0xa0, 32))
export const makThumbprint = ecThumbprint(mak.jwk)
export const otherMak = p256Key(range(0xc0, 32))
export const otherMakThumbprint = ecThumbprint(otherMak.jwk)
export const ath = b64u(sha256(Buffer.from(BEARER, "ascii")))
export const otherAth = b64u(sha256(Buffer.from(OTHER_BEARER, "ascii")))
export const osAccountInput = join(["ellmgate-os-account-v1", ENROLLMENT, OS_PRINCIPAL])
export const osAccount = b64u(hmacSha256(Buffer.from(OS_ACCOUNT_SALT, "base64url"), osAccountInput))

export function envelope({
  typ,
  tenantId = DEPLOYMENT,
  userId,
  version,
  iat = TS,
  ttl,
  nonce,
  aud,
  rawBody,
  chain,
  kid = configKid,
}) {
  const env = { v: 2, alg: "Ed25519", typ, kid, tenantId, userId, version, iat, exp: iat + ttl }
  if (nonce !== undefined) env.nonce = nonce
  if (aud !== undefined) env.aud = aud
  env.bodySha256 = sha256(rawBody).toString("hex")
  if (chain !== undefined) env.chain = chain
  return env
}
export function signEnvelope(env, signer = config) {
  const encoded = b64u(JSON.stringify(env))
  return `${encoded}.${signer.sign(encoded)}`
}

export const reported = { hostname: "build-agent-07", platform: "windows", arch: "x64", agentVersion: "1.5.0" }

export const clientWithMakMessage = join(["c2", CONSOLE, ENROLL_NONCE, device.pub, makThumbprint, "tpm"])
export const clientWithoutMakMessage = join(["c2", CONSOLE, ENROLL_NONCE, device.pub, "", ""])
export const possessionMessage = join(["ellmgate-mak-possession-v1", CONSOLE, ENROLL_NONCE, device.pub, makThumbprint])
export const possession = mak.sign(possessionMessage)
export const serverWithMakMessage = join([
  "s2",
  ENROLLMENT,
  DEPLOYMENT,
  configKid,
  ENROLL_NONCE,
  CONSOLE,
  makThumbprint,
])
export const serverWithoutMakMessage = join(["s2", ENROLLMENT, DEPLOYMENT, configKid, ENROLL_NONCE, CONSOLE, ""])
export const enrollRequestV2 = {
  v: 2,
  tokenId: TOKEN_ID,
  consoleUrl: CONSOLE,
  nonce: ENROLL_NONCE,
  deviceKeyPub: device.pub,
  mak: { pub: mak.jwk, protection: "tpm", possession },
  clientProof: hmacK(clientWithMakMessage),
  reported,
}
export const enrollRequestV2WithoutMak = {
  ...without(enrollRequestV2, "mak"),
  clientProof: hmacK(clientWithoutMakMessage),
}
export const enrollRequestV1 = {
  v: 1,
  tokenId: TOKEN_ID,
  consoleUrl: CONSOLE,
  nonce: ENROLL_NONCE,
  deviceKeyPub: device.pub,
  clientProof: hmacK(join(["c", CONSOLE, ENROLL_NONCE, device.pub])),
}
export function enrollResponseBody(mt) {
  return JSON.stringify({
    v: 2,
    enrollmentId: ENROLLMENT,
    deploymentId: DEPLOYMENT,
    consoleUrl: CONSOLE,
    signingKey: { kid: configKid, publicKey: config.pub },
    chain: [],
    issuedAt: ISSUED_AT,
    makThumbprint: mt,
    serverProof: hmacK(mt ? serverWithMakMessage : serverWithoutMakMessage),
  })
}
export const enrollV2Raw = enrollResponseBody(makThumbprint)
export const enrollV2Env = envelope({
  typ: "enrollment",
  userId: ENROLLMENT,
  version: "enrollment-v2",
  ttl: 300,
  nonce: ENROLL_NONCE,
  aud: deviceThumbprint,
  rawBody: enrollV2Raw,
})

export const attestDeviceProofMessage = join([
  "ellmgate-device-proof-v1",
  "attest",
  ENROLLMENT,
  String(TS),
  PROOF_NONCE,
])
export const attestPossessionMessage = (key) =>
  join(["ellmgate-mak-attest-v1", CONSOLE, ENROLLMENT, PROOF_NONCE, deviceThumbprint, ecThumbprint(key.jwk)])
export const attestAuthoriseMessage = (thumbprint, protection, replace) =>
  join([
    "ellmgate-mak-attest-authorise-v1",
    CONSOLE,
    ENROLLMENT,
    PROOF_NONCE,
    thumbprint,
    protection,
    replace ? "1" : "0",
  ])
export const attestPossession = mak.sign(attestPossessionMessage(mak))
export const attestAuthorisationMessage = attestAuthoriseMessage(makThumbprint, "tpm", false)
export const attestAuthorisation = device.sign(attestAuthorisationMessage)
export const attestRequest = {
  v: 1,
  mak: { pub: mak.jwk, protection: "tpm" },
  possession: attestPossession,
  authorisation: attestAuthorisation,
}
export const attestRaw = JSON.stringify({ v: 1, enrollmentId: ENROLLMENT, makThumbprint, registeredAt: ISSUED_AT })
export const attestEnv = envelope({
  typ: "enrollment",
  userId: ENROLLMENT,
  version: "machine-attestation-v1",
  ttl: 300,
  nonce: PROOF_NONCE,
  aud: deviceThumbprint,
  rawBody: attestRaw,
})

export const registerProofMessage = (bearerHash) =>
  join([
    "ellmgate-user-key-register-v1",
    CONSOLE,
    ENROLLMENT,
    user.pub,
    osAccount,
    String(TS),
    REGISTER_NONCE,
    bearerHash,
  ])
export const cosignMessage = join([
  "ellmgate-mak-cosign-v1",
  CONSOLE,
  ENROLLMENT,
  userThumbprint,
  osAccount,
  String(TS),
  REGISTER_NONCE,
  ath,
])
export const registerProof = user.sign(registerProofMessage(ath))
export const cosign = mak.sign(cosignMessage)
export const registerRequest = {
  v: 1,
  consoleUrl: CONSOLE,
  enrollmentId: ENROLLMENT,
  userKeyPub: user.pub,
  osAccount,
  ts: TS,
  nonce: REGISTER_NONCE,
  proof: registerProof,
  makCosign: cosign,
  reported: { platform: "windows", agentVersion: "1.5.0" },
}

export function certBody(overrides = {}) {
  return {
    v: 1,
    userKeyId: USER_KEY_ID,
    userKeyPub: user.pub,
    userKeyThumbprint: userThumbprint,
    enrollmentId: ENROLLMENT,
    deviceKeyThumbprint: deviceThumbprint,
    binding: "machine_attested",
    attestedAt: ISSUED_AT,
    notAfter: "2027-01-15T09:00:00.000Z",
    ...overrides,
  }
}
export function signedCert(body, envOverrides = {}, signer = config) {
  const raw = JSON.stringify(body)
  const env = envelope({
    typ: "device_cert",
    userId: SUBJECT,
    version: "device-cert-v1",
    ttl: 3600,
    aud: "gateway",
    rawBody: raw,
    ...envOverrides,
  })
  const signature = signEnvelope(env, signer)
  return { raw, body: b64u(raw), signature, compound: `${b64u(raw)}.${signature}`, envelope: env }
}
export const cert = signedCert(certBody())

export function registerResponseBody(overrides = {}) {
  return JSON.stringify({
    v: 1,
    userKeyId: USER_KEY_ID,
    enrollmentId: ENROLLMENT,
    binding: "machine_attested",
    attestedAt: ISSUED_AT,
    supersedes: null,
    deviceCert: { body: cert.body, signature: cert.signature },
    issuedAt: ISSUED_AT,
    ...overrides,
  })
}
export const registerRaw = registerResponseBody()
export function registerEnv(rawBody, overrides = {}) {
  return envelope({
    typ: "user_key",
    userId: USER_KEY_ID,
    version: "user-key-v1",
    ttl: 300,
    nonce: REGISTER_NONCE,
    aud: userThumbprint,
    rawBody,
    ...overrides,
  })
}

export const proofMessage = (purpose, bearerHash) =>
  join(["ellmgate-user-key-proof-v1", purpose, ENROLLMENT, USER_KEY_ID, String(TS), PROOF_NONCE, bearerHash])
export const purposes = ["heartbeat", "bootstrap", "config", "audit", "logs", "packs", "relinquish"]
export const userKeyProofs = Object.fromEntries(
  purposes.map((purpose) => {
    const bearerHash = purpose === "relinquish" ? "" : ath
    const message = proofMessage(purpose, bearerHash)
    return [purpose, { ath: bearerHash, message, signature: user.sign(message) }]
  }),
)
export const heartbeatMessage = (bearerHash) =>
  join(["ellmgate-mak-heartbeat-v1", ENROLLMENT, USER_KEY_ID, String(TS), PROOF_NONCE, bearerHash])
export const heartbeatAttestationMessage = heartbeatMessage(ath)
export const heartbeatAttestation = mak.sign(heartbeatAttestationMessage)

export const assertionHtu = "https://gateway.example.com:443/v1/chat/completions"
export const assertionCanonicalHtu = "https://gateway.example.com/v1/chat/completions"
export const assertionMessageFor = (bearerHash) =>
  join(["ellmgate-device-assertion-v1", "POST", assertionCanonicalHtu, bearerHash, String(TS), ASSERTION_NONCE])
export const assertionMessage = assertionMessageFor(ath)
export const assertionSignature = user.sign(assertionMessage)

export function revocationBody(scope, overrides = {}) {
  return JSON.stringify({
    v: 2,
    code: "enrollment_revoked",
    scope,
    enrollment: { state: "revoked", enrollmentId: ENROLLMENT },
    userKeyId: USER_KEY_ID,
    reregister: scope === "user_key",
    revokedAt: "2027-01-15T07:00:00.000Z",
    ...overrides,
  })
}
export function revocationEnv(rawBody, overrides = {}) {
  return envelope({
    typ: "revocation",
    userId: USER_KEY_ID,
    version: "revocation-v2",
    ttl: 300,
    nonce: PROOF_NONCE,
    aud: userThumbprint,
    rawBody,
    ...overrides,
  })
}
export function registrationNoticeKeyId(thumbprint) {
  const bytes = Buffer.from(sha256(thumbprint).subarray(0, 16))
  bytes[6] = (bytes[6] & 0x0f) | 0x80
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = bytes.toString("hex")
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}
export const registrationNoticeId = registrationNoticeKeyId(userThumbprint)
export const revocationRegistrationRaw = revocationBody("machine", { userKeyId: registrationNoticeId })
export const revocationRegistrationEnv = revocationEnv(revocationRegistrationRaw, {
  userId: registrationNoticeId,
  nonce: REGISTER_NONCE,
})
export const revocationUserKeyRaw = revocationBody("user_key")
export const revocationMachineRaw = revocationBody("machine")

export const offCurve = { ...mak.jwk, y: b64u(toBuf32(mod(mak.point[1] + 1n, P256.p))) }
export const notReduced = { ...mak.jwk, x: b64u(toBuf32(P256.p)) }
export const negatedY = { ...mak.jwk, y: b64u(toBuf32(P256.p - mak.point[1])) }
export const nonCanonicalX = mak.jwk.x.slice(0, 42) + String.fromCharCode(mak.jwk.x.charCodeAt(42) ^ 1)

export const identityKey = b64u(edEncodeY(1n))
export const identitySignedKey = b64u(edEncodeY(1n, 1))
export const orderFourKey = b64u(edEncodeY(0n))
export const orderEightKey = b64u(
  Buffer.from("c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a", "hex"),
)
export const nonCanonicalY = (() => {
  for (let y = 2n; y < 19n; y++) if (edAcceptable(edEncodeY(y))) return b64u(edEncodeY(y + ED.p))
  throw new Error("no non-canonical candidate")
})()
export const offCurveEd = (() => {
  for (let y = 2n; ; y++) {
    const decoded = edDecode(edEncodeY(y))
    if (!decoded.onCurve) return b64u(edEncodeY(y))
  }
})()
export const ed25519Keys = [
  { name: "the user key", key: user.pub, valid: true },
  { name: "the device key", key: device.pub, valid: true },
  { name: "the identity point", key: identityKey, valid: false },
  { name: "x = 0 with the sign bit set", key: identitySignedKey, valid: false },
  { name: "a point of order 4", key: orderFourKey, valid: false },
  { name: "a point of order 8", key: orderEightKey, valid: false },
  { name: "a non-canonical y encoding", key: nonCanonicalY, valid: false },
  { name: "a y with no point on the curve", key: offCurveEd, valid: false },
]
for (const entry of ed25519Keys) {
  if (edAcceptable(Buffer.from(entry.key, "base64url")) !== entry.valid) throw new Error(`ed25519 case: ${entry.name}`)
}
export const userEnrollmentCert = certBody({
  userKeyId: ENROLLMENT,
  userKeyPub: device.pub,
  userKeyThumbprint: deviceThumbprint,
  binding: "user_enrollment",
  attestedAt: null,
})
