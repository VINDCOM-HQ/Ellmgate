import { b64u, range, without } from "./math.mjs"
import {
  DEPLOYMENT,
  FOREIGN_DEPLOYMENT,
  ENROLLMENT,
  OTHER_ENROLLMENT,
  USER_KEY_ID,
  SUPERSEDED_ID,
  SUBJECT,
  PROOF_NONCE,
  REGISTER_NONCE,
  ASSERTION_NONCE,
  TS,
  NOW,
  device,
  deviceThumbprint,
  config,
  configKid,
  other,
  otherKid,
  user,
  userThumbprint,
  userBThumbprint,
  makThumbprint,
  otherMakThumbprint,
  ath,
  otherAth,
  envelope,
  signEnvelope,
  attestRaw,
  certBody,
  signedCert,
  cert,
  registerResponseBody,
  registerRaw,
  registerEnv,
  assertionHtu,
  assertionCanonicalHtu,
  assertionSignature,
  revocationBody,
  revocationEnv,
  revocationUserKeyRaw,
  revocationMachineRaw,
  userEnrollmentCert,
} from "./context.mjs"

export function run(write) {
  const anchorLink = (() => {
    const unsigned = { kid: otherKid, publicKey: other.pub, endorsedBy: configKid }
    const message = [
      "ellmgate.config-key-link.v1",
      DEPLOYMENT,
      unsigned.kid,
      unsigned.publicKey,
      unsigned.endorsedBy,
    ].join("\n")
    return { ...unsigned, sig: config.sign(message) }
  })()

  const registrationExpect = { nonce: REGISTER_NONCE, audience: userThumbprint, enrollmentId: ENROLLMENT }
  const revocationExpect = {
    nonce: PROOF_NONCE,
    audience: userThumbprint,
    enrollmentId: ENROLLMENT,
    userKeyId: USER_KEY_ID,
  }
  const certExpect = { subject: SUBJECT }
  const attestExpect = { nonce: PROOF_NONCE, audience: deviceThumbprint, enrollmentId: ENROLLMENT, makThumbprint }

  function regCase(name, valid, { raw = registerRaw, env = {}, signer = config, now = NOW, headerRaw } = {}) {
    return {
      name,
      kind: "registration",
      header: signEnvelope(registerEnv(headerRaw ?? raw, env), signer),
      rawBody: raw,
      nowSeconds: now,
      expect: registrationExpect,
      valid,
    }
  }
  function revCase(name, valid, { raw = revocationUserKeyRaw, env = {}, signer = config, now = NOW } = {}) {
    return {
      name,
      kind: "revocation",
      header: signEnvelope(revocationEnv(raw, env), signer),
      rawBody: raw,
      nowSeconds: now,
      expect: revocationExpect,
      valid,
    }
  }
  function certCase(
    name,
    valid,
    { body = certBody(), env = {}, signer = config, now = NOW, expect = certExpect } = {},
  ) {
    const signed = signedCert(body, env, signer)
    return { name, kind: "device_cert", header: signed.compound, rawBody: signed.raw, nowSeconds: now, expect, valid }
  }
  function attestCase(name, valid, { raw = attestRaw, env = {}, now = NOW, expect = attestExpect } = {}) {
    const header = signEnvelope(
      envelope({
        typ: "enrollment",
        userId: ENROLLMENT,
        version: "machine-attestation-v1",
        ttl: 300,
        nonce: PROOF_NONCE,
        aud: deviceThumbprint,
        rawBody: raw,
        ...env,
      }),
    )
    return { name, kind: "machine-attestation", header, rawBody: raw, nowSeconds: now, expect, valid }
  }

  write("user-key-signed-responses.json", {
    anchor: { deploymentId: DEPLOYMENT, keys: [{ kid: configKid, publicKey: config.pub }] },
    cases: [
      regCase("registration response", true),
      regCase("registration response at the end of its window", true, { now: TS + 300 + 120 }),
      regCase("registration response after its window", false, { now: TS + 300 + 121 }),
      regCase("registration response with another audience", false, { env: { aud: userBThumbprint } }),
      regCase("registration response signed as a revocation", false, { env: { typ: "revocation" } }),
      regCase("registration response signed as an enrolment", false, { env: { typ: "enrollment" } }),
      regCase("registration response with another version label", false, { env: { version: "user-key-v2" } }),
      regCase("registration response living 301 seconds", false, { env: { ttl: 301 } }),
      regCase("registration response for a foreign deployment", false, { env: { tenantId: FOREIGN_DEPLOYMENT } }),
      regCase("registration response with another nonce", false, { env: { nonce: PROOF_NONCE } }),
      regCase("registration response without a nonce", false, { env: { nonce: undefined } }),
      regCase("registration response signed by an unpinned key", false, { signer: other, env: { kid: otherKid } }),
      regCase("registration response signed by a key endorsed only in its chain", false, {
        signer: other,
        env: { kid: otherKid, chain: [anchorLink] },
      }),
      regCase("registration response whose body was altered", false, {
        raw: registerResponseBody({ supersedes: SUPERSEDED_ID }),
        headerRaw: registerRaw,
      }),
      regCase("registration response whose userId is not the key id", false, { env: { userId: SUPERSEDED_ID } }),
      regCase("registration response for another machine enrolment", false, {
        raw: registerResponseBody({ enrollmentId: OTHER_ENROLLMENT }),
      }),
      revCase("user-key revocation notice", true),
      revCase("machine revocation notice", true, { raw: revocationMachineRaw }),
      revCase("revocation notice with another audience", false, { env: { aud: deviceThumbprint } }),
      revCase("revocation notice labelled version 1", false, { env: { version: "revocation-v1" } }),
      revCase("revocation notice whose userId is the enrolment", false, { env: { userId: ENROLLMENT } }),
      revCase("revocation notice for another user key", false, {
        raw: revocationBody("user_key", { userKeyId: SUPERSEDED_ID }),
        env: { userId: SUPERSEDED_ID },
      }),
      revCase("revocation notice for another enrolment", false, {
        raw: revocationBody("machine", { enrollment: { state: "revoked", enrollmentId: OTHER_ENROLLMENT } }),
      }),
      revCase("version 1 notice body", false, {
        raw: JSON.stringify({
          v: 1,
          code: "enrollment_revoked",
          enrollment: { state: "revoked", enrollmentId: ENROLLMENT },
          revokedAt: "2027-01-15T07:00:00.000Z",
        }),
      }),
      revCase("revocation notice signed as a user-key response", false, { env: { typ: "user_key" } }),
      revCase("revocation notice for a foreign deployment", false, { env: { tenantId: FOREIGN_DEPLOYMENT } }),
      certCase("device certificate", true),
      certCase("device certificate for a user-key enrolment", true, { body: userEnrollmentCert }),
      certCase("device certificate with a nonce", true, { env: { nonce: PROOF_NONCE } }),
      certCase("device certificate for another subject", false, { expect: { subject: "someone-else" } }),
      certCase("device certificate with another version label", false, { env: { version: "device-cert-v2" } }),
      certCase("device certificate after its window", false, { now: TS + 3600 + 121 }),
      certCase("device certificate living 3601 seconds", false, { env: { ttl: 3601 } }),
      certCase("device certificate for the console audience", false, { env: { aud: "console" } }),
      certCase("device certificate without an audience", false, { env: { aud: undefined } }),
      certCase("device certificate signed as a user-key response", false, { env: { typ: "user_key" } }),
      certCase("device certificate for a foreign deployment", false, { env: { tenantId: FOREIGN_DEPLOYMENT } }),
      certCase("device certificate signed by an unpinned key", false, { signer: other, env: { kid: otherKid } }),
      certCase("device certificate carrying key-rotation material", false, { env: { chain: [anchorLink] } }),
      certCase("device certificate whose thumbprint does not match its key", false, {
        body: certBody({ userKeyThumbprint: userBThumbprint }),
      }),
      certCase("device certificate past notAfter", false, {
        body: certBody({ notAfter: "2027-01-15T08:00:00.000Z" }),
        now: TS + 1,
      }),
      certCase("device certificate whose notAfter outlives the signature", false, {
        body: certBody({ notAfter: "2027-01-15T09:00:01.000Z" }),
      }),
      attestCase("machine attestation response", true),
      attestCase("machine attestation response with another nonce", false, { env: { nonce: REGISTER_NONCE } }),
      attestCase("machine attestation response for another MAK", false, {
        expect: { ...attestExpect, makThumbprint: otherMakThumbprint },
      }),
      attestCase("machine attestation response signed as a revocation", false, { env: { typ: "revocation" } }),
      attestCase("machine attestation response labelled as an enrolment", false, { env: { version: "enrollment-v2" } }),
    ],
  })

  write("user-key-device-assertion.json", {
    htu: [
      { input: "https://gw.example.com:443/v1/chat", canonical: "https://gw.example.com/v1/chat" },
      { input: "http://gw.example.com:80/v1/chat", canonical: "http://gw.example.com/v1/chat" },
      { input: "https://gw.example.com/v1/chat", canonical: "https://gw.example.com/v1/chat" },
      { input: "https://gw.example.com:8443/v1/chat", canonical: "https://gw.example.com:8443/v1/chat" },
      { input: "https://[2001:db8::1]:443/v1/chat", canonical: "https://[2001:db8::1]/v1/chat" },
      { input: "https://[2001:db8::1]:8443/v1/chat", canonical: "https://[2001:db8::1]:8443/v1/chat" },
      { input: "https://[2001:db8::1]/v1/chat", canonical: "https://[2001:db8::1]/v1/chat" },
      { input: "https://gw.example.com:443", canonical: "https://gw.example.com" },
      { input: "https://gw.example.com:8443", canonical: "https://gw.example.com:8443" },
      { input: "https://gw.example.com/v1/chat?stream=true", canonical: "https://gw.example.com/v1/chat" },
      { input: "https://gw.example.com:443/v1/chat#frag", canonical: "https://gw.example.com/v1/chat" },
    ],
    headers: [
      { name: "vector assertion", value: `${TS}.${ASSERTION_NONCE}.${assertionSignature}`, valid: true },
      { name: "leading-zero timestamp", value: `0${TS}.${ASSERTION_NONCE}.${assertionSignature}`, valid: false },
      { name: "missing signature", value: `${TS}.${ASSERTION_NONCE}`, valid: false },
      { name: "extra part", value: `${TS}.${ASSERTION_NONCE}.${assertionSignature}.x`, valid: false },
      { name: "short nonce", value: `${TS}.${b64u(range(0x90, 15))}.${assertionSignature}`, valid: false },
      {
        name: "signature of 63 bytes",
        value: `${TS}.${ASSERTION_NONCE}.${b64u(Buffer.from(assertionSignature, "base64url").subarray(1))}`,
        valid: false,
      },
      {
        name: "timestamp above 2^53 - 1",
        value: `9007199254740992.${ASSERTION_NONCE}.${assertionSignature}`,
        valid: false,
      },
      { name: "empty", value: "", valid: false },
    ],
    verification: [
      { name: "vector assertion", htm: "POST", htu: assertionHtu, ath, valid: true },
      { name: "portless htu", htm: "POST", htu: assertionCanonicalHtu, ath, valid: true },
      { name: "another method", htm: "GET", htu: assertionHtu, ath, valid: false },
      { name: "another path", htm: "POST", htu: "https://gateway.example.com/v1/embeddings", ath, valid: false },
      { name: "another bearer", htm: "POST", htu: assertionHtu, ath: otherAth, valid: false },
      { name: "lowercase method", htm: "post", htu: assertionHtu, ath, valid: false },
    ],
  })
}
