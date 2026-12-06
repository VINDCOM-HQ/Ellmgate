import crypto from "node:crypto"
import fs from "node:fs"

const OUT = process.argv[2]
if (!OUT) throw new Error("usage: gen-gateway-trust-vectors.mjs <output file>")

const PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex")
const LINK_DOMAIN = "ellmgate.config-key-link.v1"
const TENANT = "11111111-2222-4333-8444-555555555555"
const IAT = 1800000000
const TTL_SECONDS = 300
const REVISION = "a".repeat(64)

const b64u = (bytes) => Buffer.from(bytes).toString("base64url")
const range = (start, length) => Buffer.from(Array.from({ length }, (_, index) => (start + index) & 0xff))
const sha256 = (value) => crypto.createHash("sha256").update(value).digest()

function ed25519(seed) {
  const key = crypto.createPrivateKey({ key: Buffer.concat([PKCS8_PREFIX, seed]), format: "der", type: "pkcs8" })
  const publicKey = crypto.createPublicKey(key).export({ format: "jwk" }).x
  const kid = "k1_" + b64u(sha256(Buffer.from(publicKey, "base64url")).subarray(0, 12))
  return { kid, publicKey, sign: (message) => b64u(crypto.sign(null, Buffer.from(message), key)) }
}

const k1 = ed25519(range(0x10, 32))
const k2 = ed25519(range(0x30, 32))

const rawBody = JSON.stringify({
  revision: REVISION,
  issuers: [
    {
      kind: "local",
      issuer: "https://console.example.com",
      audiences: ["ellmgate-gateway"],
      jwks: { keys: [{ kty: "RSA", n: "AQAB", e: "AQAB", alg: "RS256", use: "sig", kid: "local-1" }] },
      tenantDirectoryId: null,
      tenantClaim: "tid",
      userIdClaim: null,
      allowedClientIds: null,
    },
  ],
})

function signed(key, typ, extra = {}) {
  const envelope = {
    v: 2,
    alg: "Ed25519",
    typ,
    kid: key.kid,
    tenantId: TENANT,
    userId: "gateway",
    version: REVISION,
    iat: IAT,
    exp: IAT + TTL_SECONDS,
    bodySha256: sha256(rawBody).toString("hex"),
    ...extra,
  }
  const encoded = b64u(Buffer.from(JSON.stringify(envelope)))
  return `${encoded}.${key.sign(encoded)}`
}

const unsignedLink = { kid: k2.kid, publicKey: k2.publicKey, endorsedBy: k1.kid }
const link = {
  ...unsignedLink,
  sig: k1.sign([LINK_DOMAIN, TENANT, unsignedLink.kid, unsignedLink.publicKey, unsignedLink.endorsedBy].join("\n")),
}

const vectors = {
  generator: "packages/gateway/src/trusted_issuers/fixtures/generator/gen-gateway-trust-vectors.mjs (node:crypto only)",
  tenantId: TENANT,
  iat: IAT,
  revision: REVISION,
  rawBody,
  pin: `${k1.kid}:${k1.publicKey}`,
  k2: `${k2.kid}:${k2.publicKey}`,
  headers: {
    signedByK1: signed(k1, "gateway_trust"),
    signedByRotatedK2: signed(k2, "gateway_trust", { chain: [link] }),
    signedAsConfig: signed(k1, "config"),
  },
}

fs.writeFileSync(OUT, JSON.stringify(vectors, null, 2) + "\n")
