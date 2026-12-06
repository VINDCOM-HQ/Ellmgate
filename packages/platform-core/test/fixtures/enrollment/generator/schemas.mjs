import { b64u, range, without } from "./math.mjs"
import {
  ed25519,
  CONSOLE,
  DEPLOYMENT,
  ENROLLMENT,
  USER_KEY_ID,
  SUPERSEDED_ID,
  SUBJECT,
  PROOF_NONCE,
  OS_ACCOUNT_SALT,
  TS,
  ISSUED_AT,
  MAK_KEY_NAME,
  device,
  deviceThumbprint,
  config,
  user,
  userThumbprint,
  mak,
  makThumbprint,
  otherMak,
  ath,
  osAccount,
  reported,
  possessionMessage,
  possession,
  enrollRequestV2,
  enrollRequestV2WithoutMak,
  enrollRequestV1,
  enrollResponseBody,
  enrollV2Raw,
  attestPossessionMessage,
  attestAuthoriseMessage,
  attestPossession,
  attestAuthorisationMessage,
  attestAuthorisation,
  attestRequest,
  attestRaw,
  registerProofMessage,
  cosignMessage,
  registerProof,
  cosign,
  registerRequest,
  certBody,
  cert,
  registerRaw,
  proofMessage,
  userKeyProofs,
  heartbeatMessage,
  heartbeatAttestationMessage,
  heartbeatAttestation,
  assertionMessageFor,
  assertionSignature,
  revocationUserKeyRaw,
  revocationMachineRaw,
  offCurve,
  notReduced,
  negatedY,
  nonCanonicalX,
  identityKey,
  orderEightKey,
  nonCanonicalY,
  offCurveEd,
  ed25519Keys,
  userEnrollmentCert,
} from "./context.mjs"

export function run(write) {
  write("user-key-ed25519-keys.json", { cases: ed25519Keys })

  write("user-key-enroll-request-v2.json", {
    valid: [
      { name: "machine enrolment with a TPM MAK", value: enrollRequestV2 },
      {
        name: "machine enrolment with a software MAK",
        value: { ...enrollRequestV2, mak: { ...enrollRequestV2.mak, protection: "software" } },
      },
      { name: "version 2 without a MAK", value: enrollRequestV2WithoutMak },
      { name: "without reported details", value: without(enrollRequestV2, "reported") },
      {
        name: "a MAK whose y coordinate is the negated point (still on the curve)",
        value: { ...enrollRequestV2, mak: { ...enrollRequestV2.mak, pub: negatedY } },
      },
    ],
    invalid: [
      { name: "version 1", value: { ...enrollRequestV2, v: 1 } },
      { name: "version 3", value: { ...enrollRequestV2, v: 3 } },
      {
        name: "DER possession signature",
        value: { ...enrollRequestV2, mak: { ...enrollRequestV2.mak, possession: mak.signDer(possessionMessage) } },
      },
      { name: "off-curve MAK point", value: { ...enrollRequestV2, mak: { ...enrollRequestV2.mak, pub: offCurve } } },
      {
        name: "MAK coordinate not reduced modulo p",
        value: { ...enrollRequestV2, mak: { ...enrollRequestV2.mak, pub: notReduced } },
      },
      {
        name: "non-canonical base64url MAK coordinate",
        value: { ...enrollRequestV2, mak: { ...enrollRequestV2.mak, pub: { ...mak.jwk, x: nonCanonicalX } } },
      },
      {
        name: "padded base64url MAK coordinate",
        value: { ...enrollRequestV2, mak: { ...enrollRequestV2.mak, pub: { ...mak.jwk, x: mak.jwk.x + "=" } } },
      },
      {
        name: "MAK coordinate of 31 bytes",
        value: {
          ...enrollRequestV2,
          mak: {
            ...enrollRequestV2.mak,
            pub: { ...mak.jwk, x: b64u(Buffer.from(mak.jwk.x, "base64url").subarray(1)) },
          },
        },
      },
      { name: "MAK without possession", value: { ...enrollRequestV2, mak: { pub: mak.jwk, protection: "tpm" } } },
      {
        name: "MAK with a private parameter",
        value: { ...enrollRequestV2, mak: { ...enrollRequestV2.mak, pub: { ...mak.jwk, d: b64u(range(0xa0, 32)) } } },
      },
      {
        name: "MAK of type OKP",
        value: { ...enrollRequestV2, mak: { ...enrollRequestV2.mak, pub: { ...mak.jwk, kty: "OKP" } } },
      },
      {
        name: "MAK on curve P-384",
        value: { ...enrollRequestV2, mak: { ...enrollRequestV2.mak, pub: { ...mak.jwk, crv: "P-384" } } },
      },
      {
        name: "unknown MAK protection",
        value: { ...enrollRequestV2, mak: { ...enrollRequestV2.mak, protection: "hsm" } },
      },
      {
        name: "unknown field in the MAK",
        value: { ...enrollRequestV2, mak: { ...enrollRequestV2.mak, alg: "ES256" } },
      },
      { name: "null MAK", value: { ...enrollRequestV2, mak: null } },
      { name: "unknown top-level field", value: { ...enrollRequestV2, makThumbprint } },
      { name: "missing client proof", value: without(enrollRequestV2, "clientProof") },
      { name: "small-order device key", value: { ...enrollRequestV2, deviceKeyPub: orderEightKey } },
      { name: "non-canonical device key", value: { ...enrollRequestV2, deviceKeyPub: nonCanonicalY } },
    ],
  })

  const enrollV2Body = JSON.parse(enrollV2Raw)
  write("user-key-enroll-response-v2.json", {
    valid: [
      { name: "response that accepted the MAK", value: enrollV2Body },
      { name: "response to a request without a MAK", value: JSON.parse(enrollResponseBody(null)) },
    ],
    invalid: [
      { name: "version 1", value: { ...enrollV2Body, v: 1 } },
      { name: "missing makThumbprint", value: without(enrollV2Body, "makThumbprint") },
      { name: "malformed makThumbprint", value: { ...enrollV2Body, makThumbprint: "short" } },
      { name: "unknown field", value: { ...enrollV2Body, mak: mak.jwk } },
    ],
  })

  write("user-key-machine-attestation-request.json", {
    valid: [
      { name: "first attestation", value: attestRequest },
      { name: "replacement", value: { ...attestRequest, replace: true } },
      { name: "explicit no replacement", value: { ...attestRequest, replace: false } },
      { name: "software MAK", value: { ...attestRequest, mak: { pub: mak.jwk, protection: "software" } } },
    ],
    invalid: [
      { name: "version 2", value: { ...attestRequest, v: 2 } },
      { name: "missing possession", value: without(attestRequest, "possession") },
      { name: "missing device-key authorisation", value: without(attestRequest, "authorisation") },
      {
        name: "authorisation of 63 bytes",
        value: { ...attestRequest, authorisation: b64u(Buffer.from(attestAuthorisation, "base64url").subarray(1)) },
      },
      {
        name: "possession inside the MAK",
        value: { ...attestRequest, mak: { ...attestRequest.mak, possession: attestPossession } },
      },
      { name: "off-curve MAK", value: { ...attestRequest, mak: { pub: offCurve, protection: "tpm" } } },
      { name: "DER possession", value: { ...attestRequest, possession: mak.signDer(attestPossessionMessage(mak)) } },
      { name: "replace as a string", value: { ...attestRequest, replace: "true" } },
      { name: "unknown field", value: { ...attestRequest, enrollmentId: ENROLLMENT } },
    ],
  })

  const swappedRequest = {
    ...attestRequest,
    mak: { pub: otherMak.jwk, protection: "tpm" },
    possession: otherMak.sign(attestPossessionMessage(otherMak)),
  }
  write("user-key-machine-attestation-authorisation.json", {
    context: {
      consoleUrl: CONSOLE,
      enrollmentId: ENROLLMENT,
      proofNonce: PROOF_NONCE,
      deviceKeyPub: device.pub,
      deviceKeyThumbprint: deviceThumbprint,
    },
    cases: [
      { name: "the vector request", request: attestRequest, possession: true, authorised: true },
      {
        name: "a replacement authorised by the device key",
        request: {
          ...attestRequest,
          replace: true,
          authorisation: device.sign(attestAuthoriseMessage(makThumbprint, "tpm", true)),
        },
        possession: true,
        authorised: true,
      },
      {
        name: "explicit replace false with the same authorisation",
        request: { ...attestRequest, replace: false },
        possession: true,
        authorised: true,
      },
      {
        name: "an on-path party swaps in its own MAK and re-signs possession",
        request: swappedRequest,
        possession: true,
        authorised: false,
      },
      {
        name: "replace flipped to true",
        request: { ...attestRequest, replace: true },
        possession: true,
        authorised: false,
      },
      {
        name: "protection flipped to software",
        request: { ...attestRequest, mak: { ...attestRequest.mak, protection: "software" } },
        possession: true,
        authorised: false,
      },
      {
        name: "authorisation by another Ed25519 key",
        request: { ...attestRequest, authorisation: user.sign(attestAuthorisationMessage) },
        possession: true,
        authorised: false,
      },
    ],
  })

  const attestBody = JSON.parse(attestRaw)
  write("user-key-machine-attestation-response.json", {
    valid: [{ name: "registered MAK", value: attestBody }],
    invalid: [
      { name: "version 2", value: { ...attestBody, v: 2 } },
      { name: "malformed thumbprint", value: { ...attestBody, makThumbprint: "x" } },
      { name: "missing registeredAt", value: without(attestBody, "registeredAt") },
      { name: "unknown field", value: { ...attestBody, protection: "tpm" } },
    ],
  })

  write("user-key-registration-request.json", {
    valid: [
      { name: "machine-attested registration", value: registerRequest },
      { name: "asserted registration (no co-signature)", value: without(registerRequest, "makCosign") },
      { name: "without reported details", value: without(registerRequest, "reported") },
      { name: "reported platform only", value: { ...registerRequest, reported: { platform: "macos" } } },
    ],
    invalid: [
      { name: "version 2", value: { ...registerRequest, v: 2 } },
      { name: "body names a user", value: { ...registerRequest, userId: SUBJECT } },
      { name: "non-canonical console URL", value: { ...registerRequest, consoleUrl: CONSOLE + "/" } },
      { name: "uppercase enrolment id", value: { ...registerRequest, enrollmentId: ENROLLMENT.toUpperCase() } },
      { name: "short osAccount", value: { ...registerRequest, osAccount: osAccount.slice(0, 42) } },
      { name: "negative timestamp", value: { ...registerRequest, ts: -1 } },
      { name: "fractional timestamp", value: { ...registerRequest, ts: 1800000000.5 } },
      { name: "timestamp as a string", value: { ...registerRequest, ts: String(TS) } },
      { name: "timestamp above 2^53 - 1", value: { ...registerRequest, ts: 9007199254740992 } },
      { name: "nonce of 15 bytes", value: { ...registerRequest, nonce: b64u(range(0x80, 15)) } },
      { name: "DER co-signature", value: { ...registerRequest, makCosign: mak.signDer(cosignMessage) } },
      { name: "null co-signature", value: { ...registerRequest, makCosign: null } },
      {
        name: "proof of 63 bytes",
        value: { ...registerRequest, proof: b64u(Buffer.from(registerProof, "base64url").subarray(1)) },
      },
      {
        name: "co-signature of 65 bytes",
        value: {
          ...registerRequest,
          makCosign: b64u(Buffer.concat([Buffer.from(cosign, "base64url"), Buffer.alloc(1)])),
        },
      },
      { name: "reported hostname", value: { ...registerRequest, reported: { platform: "windows", hostname: "pc-1" } } },
      { name: "reported unknown platform", value: { ...registerRequest, reported: { platform: "freebsd" } } },
      { name: "unknown field", value: { ...registerRequest, ath } },
      { name: "identity point as the user key", value: { ...registerRequest, userKeyPub: identityKey } },
      { name: "small-order user key", value: { ...registerRequest, userKeyPub: orderEightKey } },
      { name: "non-canonical user key", value: { ...registerRequest, userKeyPub: nonCanonicalY } },
      { name: "user key not on the curve", value: { ...registerRequest, userKeyPub: offCurveEd } },
    ],
  })

  const registerBody = JSON.parse(registerRaw)
  write("user-key-registration-response.json", {
    valid: [
      { name: "machine-attested key", value: registerBody },
      {
        name: "asserted key that supersedes an earlier one",
        value: { ...registerBody, binding: "asserted", attestedAt: null, supersedes: SUPERSEDED_ID },
      },
    ],
    invalid: [
      { name: "machine-attested without attestedAt", value: { ...registerBody, attestedAt: null } },
      { name: "asserted with attestedAt", value: { ...registerBody, binding: "asserted" } },
      { name: "binding user_enrollment", value: { ...registerBody, binding: "user_enrollment" } },
      { name: "missing attestedAt", value: without(registerBody, "attestedAt") },
      { name: "missing supersedes", value: without(registerBody, "supersedes") },
      { name: "device cert without signature", value: { ...registerBody, deviceCert: { body: cert.body } } },
      {
        name: "device cert signature without a dot",
        value: { ...registerBody, deviceCert: { body: cert.body, signature: cert.signature.replace(".", "") } },
      },
      { name: "malformed supersedes", value: { ...registerBody, supersedes: "not-a-uuid" } },
      { name: "unknown field", value: { ...registerBody, userId: SUBJECT } },
    ],
  })

  const proofValue = {
    enrollmentId: ENROLLMENT,
    userKeyId: USER_KEY_ID,
    ts: TS,
    nonce: PROOF_NONCE,
    signature: userKeyProofs.heartbeat.signature,
  }
  write("user-key-proof.json", {
    valid: [
      { name: "heartbeat proof", value: proofValue },
      { name: "timestamp zero", value: { ...proofValue, ts: 0 } },
    ],
    invalid: [
      { name: "missing user key id", value: without(proofValue, "userKeyId") },
      { name: "uppercase user key id", value: { ...proofValue, userKeyId: USER_KEY_ID.toUpperCase() } },
      {
        name: "signature of 63 bytes",
        value: { ...proofValue, signature: b64u(Buffer.from(proofValue.signature, "base64url").subarray(1)) },
      },
      { name: "unknown field", value: { ...proofValue, purpose: "heartbeat" } },
    ],
  })

  write("user-key-ath-binding.json", {
    cases: [
      {
        name: "heartbeat proof with the bearer hash",
        kind: "proof",
        purpose: "heartbeat",
        ath,
        signature: user.sign(proofMessage("heartbeat", ath)),
        valid: true,
      },
      {
        name: "relinquish proof with an empty ath",
        kind: "proof",
        purpose: "relinquish",
        ath: "",
        signature: user.sign(proofMessage("relinquish", "")),
        valid: true,
      },
      {
        name: "heartbeat proof with an empty ath",
        kind: "proof",
        purpose: "heartbeat",
        ath: "",
        signature: user.sign(proofMessage("heartbeat", "")),
        valid: false,
      },
      {
        name: "config proof with an empty ath",
        kind: "proof",
        purpose: "config",
        ath: "",
        signature: user.sign(proofMessage("config", "")),
        valid: false,
      },
      {
        name: "relinquish proof bound to a bearer",
        kind: "proof",
        purpose: "relinquish",
        ath,
        signature: user.sign(proofMessage("relinquish", ath)),
        valid: false,
      },
      {
        name: "bootstrap proof with a padded ath",
        kind: "proof",
        purpose: "bootstrap",
        ath: ath + "=",
        signature: user.sign(proofMessage("bootstrap", ath + "=")),
        valid: false,
      },
      {
        name: "bootstrap proof with a 42-character ath",
        kind: "proof",
        purpose: "bootstrap",
        ath: ath.slice(0, 42),
        signature: user.sign(proofMessage("bootstrap", ath.slice(0, 42))),
        valid: false,
      },
      {
        name: "heartbeat attestation with the bearer hash",
        kind: "heartbeat",
        ath,
        signature: heartbeatAttestation,
        valid: true,
      },
      {
        name: "heartbeat attestation with an empty ath",
        kind: "heartbeat",
        ath: "",
        signature: mak.sign(heartbeatMessage("")),
        valid: false,
      },
      {
        name: "device assertion with the bearer hash",
        kind: "assertion",
        ath,
        signature: assertionSignature,
        valid: true,
      },
      {
        name: "device assertion with an empty ath",
        kind: "assertion",
        ath: "",
        signature: user.sign(assertionMessageFor("")),
        valid: false,
      },
      { name: "registration with the bearer hash", kind: "register", ath, signature: registerProof, valid: true },
      {
        name: "registration with an empty ath",
        kind: "register",
        ath: "",
        signature: user.sign(registerProofMessage("")),
        valid: false,
      },
    ],
  })

  const H = {
    "x-ellmgate-enrollment-id": ENROLLMENT,
    "x-ellmgate-user-key-id": USER_KEY_ID,
    "x-ellmgate-device-timestamp": String(TS),
    "x-ellmgate-device-nonce": PROOF_NONCE,
    "x-ellmgate-device-signature": userKeyProofs.heartbeat.signature,
    "x-ellmgate-machine-attestation": heartbeatAttestation,
  }
  const deviceSet = {
    "x-ellmgate-enrollment-id": ENROLLMENT,
    "x-ellmgate-device-timestamp": String(TS),
    "x-ellmgate-device-nonce": PROOF_NONCE,
    "x-ellmgate-device-signature": userKeyProofs.heartbeat.signature,
  }
  const userKeySet = without(H, "x-ellmgate-machine-attestation")
  const headerCases = [
    { name: "no headers", purpose: "heartbeat", headers: {}, expected: "absent" },
    { name: "unrelated headers only", purpose: "config", headers: { "x-request-id": "abc" }, expected: "absent" },
    { name: "the four device headers", purpose: "heartbeat", headers: deviceSet, expected: "device" },
    { name: "device headers for attest", purpose: "attest", headers: deviceSet, expected: "device" },
    { name: "device headers for unenroll", purpose: "unenroll", headers: deviceSet, expected: "device" },
    { name: "device headers for relinquish", purpose: "relinquish", headers: deviceSet, expected: "malformed" },
    { name: "device headers for register", purpose: "register", headers: deviceSet, expected: "malformed" },
    { name: "the five user-key headers", purpose: "bootstrap", headers: userKeySet, expected: "user-key" },
    { name: "user-key headers for relinquish", purpose: "relinquish", headers: userKeySet, expected: "user-key" },
    { name: "user-key headers with attestation at heartbeat", purpose: "heartbeat", headers: H, expected: "user-key" },
    { name: "user-key headers with attestation at config", purpose: "config", headers: H, expected: "malformed" },
    { name: "user-key headers for unenroll", purpose: "unenroll", headers: userKeySet, expected: "malformed" },
    { name: "user-key headers for attest", purpose: "attest", headers: userKeySet, expected: "malformed" },
    { name: "user-key headers for register", purpose: "register", headers: userKeySet, expected: "malformed" },
    {
      name: "attestation header alone",
      purpose: "heartbeat",
      headers: { "x-ellmgate-machine-attestation": heartbeatAttestation },
      expected: "malformed",
    },
    {
      name: "device headers with attestation",
      purpose: "heartbeat",
      headers: { ...deviceSet, "x-ellmgate-machine-attestation": heartbeatAttestation },
      expected: "malformed",
    },
    {
      name: "user key id alone",
      purpose: "heartbeat",
      headers: { "x-ellmgate-user-key-id": USER_KEY_ID },
      expected: "malformed",
    },
    ...Object.keys(userKeySet)
      .filter((name) => name !== "x-ellmgate-user-key-id")
      .map((name) => ({
        name: `user-key set without ${name}`,
        purpose: "heartbeat",
        headers: without(userKeySet, name),
        expected: "malformed",
      })),
    ...Object.keys(deviceSet).map((name) => ({
      name: `device set without ${name}`,
      purpose: "heartbeat",
      headers: without(deviceSet, name),
      expected: "malformed",
    })),
    {
      name: "leading-zero timestamp",
      purpose: "heartbeat",
      headers: { ...userKeySet, "x-ellmgate-device-timestamp": `0${TS}` },
      expected: "malformed",
    },
    {
      name: "malformed user key id",
      purpose: "heartbeat",
      headers: { ...userKeySet, "x-ellmgate-user-key-id": "not-a-uuid" },
      expected: "malformed",
    },
    {
      name: "malformed attestation",
      purpose: "heartbeat",
      headers: { ...H, "x-ellmgate-machine-attestation": mak.signDer(heartbeatAttestationMessage) },
      expected: "malformed",
    },
    {
      name: "empty user key id",
      purpose: "heartbeat",
      headers: { ...userKeySet, "x-ellmgate-user-key-id": "" },
      expected: "malformed",
    },
  ]
  const pairings = []
  for (const purpose of [
    "heartbeat",
    "unenroll",
    "bootstrap",
    "config",
    "audit",
    "logs",
    "packs",
    "attest",
    "relinquish",
    "register",
  ]) {
    pairings.push({
      kind: "device",
      purpose,
      accepted: ["heartbeat", "unenroll", "bootstrap", "config", "audit", "logs", "packs", "attest"].includes(purpose),
    })
    pairings.push({
      kind: "user-key",
      purpose,
      accepted: ["heartbeat", "bootstrap", "config", "audit", "logs", "packs", "relinquish"].includes(purpose),
    })
  }
  write("user-key-proof-headers.json", { cases: headerCases, pairings })

  const revUser = JSON.parse(revocationUserKeyRaw)
  const revMachine = JSON.parse(revocationMachineRaw)
  write("user-key-revocation-notice-v2.json", {
    valid: [
      { name: "user key revoked automatically (re-register)", value: revUser },
      { name: "user key revoked by an admin with a block", value: { ...revUser, reregister: false } },
      { name: "machine enrolment revoked", value: revMachine },
    ],
    invalid: [
      { name: "version 1", value: { ...revUser, v: 1 } },
      { name: "unknown scope", value: { ...revUser, scope: "device" } },
      { name: "state active", value: { ...revUser, enrollment: { state: "active", enrollmentId: ENROLLMENT } } },
      { name: "enrolment without an id", value: { ...revUser, enrollment: { state: "revoked" } } },
      { name: "missing userKeyId", value: without(revUser, "userKeyId") },
      { name: "reregister as a string", value: { ...revUser, reregister: "yes" } },
      { name: "wrong code", value: { ...revUser, code: "revoked" } },
      { name: "unknown field", value: { ...revUser, reason: "admin" } },
    ],
  })

  const enrollmentEntry = {
    kind: "enrollment",
    enrollmentId: ENROLLMENT,
    deviceKeyThumbprint: deviceThumbprint,
    makThumbprint,
    deviceIds: ["0b6a3c1e-2d4f-4a5b-8c6d-7e8f9a0b1c2d"],
    revokedAt: "2027-01-15T07:00:00.000Z",
  }
  const userKeyEntry = {
    kind: "user_key",
    enrollmentId: ENROLLMENT,
    userKeyId: USER_KEY_ID,
    userKeyThumbprint: userThumbprint,
    revokedAt: "2027-01-15T07:05:00.000Z",
  }
  const feed = {
    v: 2,
    revocations: [enrollmentEntry, userKeyEntry],
    nextCursor: "eyJ0IjoiMjAyNy0wMS0xNVQwNzowNTowMC4wMDBaIn0",
    pollIntervalSeconds: 30,
  }
  write("user-key-revocation-feed-v2.json", {
    valid: [
      { name: "machine and user-key revocations", value: feed },
      { name: "empty last page", value: { ...feed, revocations: [], nextCursor: null } },
      {
        name: "legacy enrolment without a MAK",
        value: { ...feed, revocations: [{ ...enrollmentEntry, makThumbprint: null, deviceIds: [] }] },
      },
    ],
    invalid: [
      { name: "version 1", value: { ...feed, v: 1 } },
      { name: "unknown kind", value: { ...feed, revocations: [{ ...userKeyEntry, kind: "device" }] } },
      { name: "entry without kind", value: { ...feed, revocations: [without(userKeyEntry, "kind")] } },
      { name: "user-key entry with deviceIds", value: { ...feed, revocations: [{ ...userKeyEntry, deviceIds: [] }] } },
      {
        name: "enrolment entry without makThumbprint",
        value: { ...feed, revocations: [without(enrollmentEntry, "makThumbprint")] },
      },
      {
        name: "enrolment entry with an uppercase device id",
        value: {
          ...feed,
          revocations: [{ ...enrollmentEntry, deviceIds: [enrollmentEntry.deviceIds[0].toUpperCase()] }],
        },
      },
      { name: "poll interval above the propagation bound", value: { ...feed, pollIntervalSeconds: 61 } },
      { name: "cursor with a dot", value: { ...feed, nextCursor: "a.b" } },
      { name: "unknown field", value: { ...feed, tenantId: DEPLOYMENT } },
    ],
  })

  write("user-key-relinquish-request.json", {
    valid: [
      { name: "empty object", value: {} },
      { name: "IdP refusal", value: { reason: "idp_refused" } },
    ],
    invalid: [
      { name: "reason relinquished", value: { reason: "relinquished" } },
      { name: "reason null", value: { reason: null } },
      { name: "version field", value: { v: 1 } },
      { name: "names a user key", value: { userKeyId: USER_KEY_ID } },
      { name: "array body", value: [] },
    ],
  })
  write("user-key-relinquish-response.json", {
    valid: [{ name: "revoked", value: { data: { state: "revoked", userKeyId: USER_KEY_ID } } }],
    invalid: [
      { name: "state unenrolled", value: { data: { state: "unenrolled", userKeyId: USER_KEY_ID } } },
      { name: "unknown field", value: { data: { state: "revoked", userKeyId: USER_KEY_ID, reason: "idp_refused" } } },
      { name: "version field", value: { data: { v: 1, state: "revoked", userKeyId: USER_KEY_ID } } },
      { name: "no data envelope", value: { state: "revoked", userKeyId: USER_KEY_ID } },
    ],
  })

  const machineDocument = { v: 1, enrollmentId: ENROLLMENT, osAccountSalt: OS_ACCOUNT_SALT }
  write("user-key-machine-document.json", {
    valid: [{ name: "machine user-keys document", value: machineDocument }],
    invalid: [
      { name: "version 2", value: { ...machineDocument, v: 2 } },
      { name: "salt of 16 bytes", value: { ...machineDocument, osAccountSalt: b64u(range(0xe0, 16)) } },
      { name: "missing salt", value: without(machineDocument, "osAccountSalt") },
      { name: "uppercase enrolment id", value: { ...machineDocument, enrollmentId: ENROLLMENT.toUpperCase() } },
      { name: "unknown field", value: { ...machineDocument, makThumbprint } },
    ],
  })

  const attestationDocument = {
    v: 1,
    enrollmentId: ENROLLMENT,
    keyName: MAK_KEY_NAME,
    provider: "platform",
    makThumbprint,
    createdAt: ISSUED_AT,
  }
  write("user-key-machine-attestation-document.json", {
    valid: [
      { name: "TPM-backed machine attestation key", value: attestationDocument },
      { name: "software machine attestation key", value: { ...attestationDocument, provider: "software" } },
    ],
    invalid: [
      { name: "version 2", value: { ...attestationDocument, v: 2 } },
      { name: "provider tpm", value: { ...attestationDocument, provider: "tpm" } },
      {
        name: "key name without the random suffix",
        value: { ...attestationDocument, keyName: MAK_KEY_NAME.slice(0, 29) },
      },
      { name: "key name with uppercase hex", value: { ...attestationDocument, keyName: MAK_KEY_NAME.toUpperCase() } },
      {
        name: "key name of another product",
        value: { ...attestationDocument, keyName: "Other-MAK-0123456789abcdef-01234567" },
      },
      { name: "padded thumbprint", value: { ...attestationDocument, makThumbprint: makThumbprint + "=" } },
      { name: "created without an offset", value: { ...attestationDocument, createdAt: "2027-01-15T08:00:00" } },
      { name: "uppercase enrolment id", value: { ...attestationDocument, enrollmentId: ENROLLMENT.toUpperCase() } },
      { name: "missing key name", value: without(attestationDocument, "keyName") },
      { name: "unknown field", value: { ...attestationDocument, protection: "tpm" } },
    ],
  })

  write("user-key-mak-requirement.json", {
    cases: [
      { name: "version 1 when a MAK is optional", request: enrollRequestV1, requirement: "optional", satisfied: true },
      {
        name: "version 1 fallback when a MAK is required",
        request: enrollRequestV1,
        requirement: "required",
        satisfied: false,
      },
      {
        name: "version 2 without a MAK when one is required",
        request: enrollRequestV2WithoutMak,
        requirement: "required",
        satisfied: false,
      },
      {
        name: "version 2 without a MAK when optional",
        request: enrollRequestV2WithoutMak,
        requirement: "optional",
        satisfied: true,
      },
      {
        name: "version 2 with a MAK when required",
        request: enrollRequestV2,
        requirement: "required",
        satisfied: true,
      },
    ],
  })
  write("user-key-device-cert.json", {
    valid: [
      { name: "machine-attested user key", value: certBody() },
      { name: "asserted user key", value: certBody({ binding: "asserted", attestedAt: null }) },
      { name: "user-key enrolment", value: userEnrollmentCert },
    ],
    invalid: [
      { name: "machine-attested without attestedAt", value: certBody({ attestedAt: null }) },
      { name: "asserted with attestedAt", value: certBody({ binding: "asserted" }) },
      { name: "user enrolment with a separate key id", value: { ...userEnrollmentCert, userKeyId: USER_KEY_ID } },
      {
        name: "user enrolment whose key is not the device key",
        value: { ...userEnrollmentCert, userKeyThumbprint: userThumbprint, userKeyPub: user.pub },
      },
      { name: "user enrolment with attestedAt", value: { ...userEnrollmentCert, attestedAt: ISSUED_AT } },
      { name: "unknown binding", value: certBody({ binding: "none" }) },
      { name: "missing notAfter", value: without(certBody(), "notAfter") },
      { name: "unknown field", value: certBody({ subject: SUBJECT }) },
      { name: "small-order user key", value: certBody({ userKeyPub: orderEightKey }) },
    ],
  })
}
