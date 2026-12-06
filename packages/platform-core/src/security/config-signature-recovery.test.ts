import { describe, expect, test } from "bun:test"
import { ConfigSignature } from "@vindcom/platform-core/security/config-signature"
import vectors from "./config-signature-fixtures/recovery-vectors.json"

type KeyName = keyof typeof vectors.keys
type HeaderName = keyof typeof vectors.headers
type Case = (typeof vectors.cases)[number]

const now = vectors.iat + 10

function key(name: string): ConfigSignature.PublicKey {
  const entry = vectors.keys[name as KeyName]
  if (!entry) throw new Error(`unknown fixture key ${name}`)
  return entry
}

function anchorFor(spec: Case["anchor"]): ConfigSignature.TrustAnchor {
  return {
    v: 1,
    tenantId: spec.deploymentId,
    keys: spec.keys.map(key),
    ...(spec.recovery ? { recovery: key(spec.recovery) } : {}),
  }
}

function verifyCase(entry: Case): Promise<ConfigSignature.VerifyResult> {
  return ConfigSignature.verify({
    header: vectors.headers[entry.header as HeaderName],
    rawBody: vectors.configBody,
    typ: "config",
    anchor: anchorFor(entry.anchor),
    expectedNonce: vectors.nonce,
    expectedUserId: vectors.userId,
    nowSeconds: now,
  })
}

describe("recovery endorsement wire format", () => {
  test("the domains are distinct from the config key link domain", () => {
    expect(vectors.domains.configLink).toBe(ConfigSignature.LINK_DOMAIN)
    expect(vectors.domains.recoveryEndorsement).toBe(ConfigSignature.RECOVERY_LINK_DOMAIN)
    expect(vectors.domains.recoveryRotation).toBe(ConfigSignature.RECOVERY_ROTATION_DOMAIN)
    expect(new Set(Object.values(vectors.domains)).size).toBe(Object.keys(vectors.domains).length)
  })

  test("link messages are byte-for-byte the frozen strings", () => {
    expect(ConfigSignature.domainLinkMessage("recovery", vectors.deploymentId, vectors.links.recoveryEndorsement)).toBe(
      vectors.messages.recoveryEndorsement,
    )
    expect(
      ConfigSignature.domainLinkMessage("recovery-rotation", vectors.deploymentId, vectors.links.recoveryRotation),
    ).toBe(vectors.messages.recoveryRotation)
    expect(ConfigSignature.domainLinkMessage("config", vectors.deploymentId, vectors.links.configDomainForgery)).toBe(
      ConfigSignature.linkMessage(vectors.deploymentId, vectors.links.configDomainForgery),
    )
  })

  test("frozen kids match their key bytes", async () => {
    for (const entry of Object.values(vectors.keys)) {
      expect(await ConfigSignature.deriveKid(entry.publicKey)).toBe(entry.kid)
    }
  })

  test("verifyLink accepts only the matching domain, deployment and endorser", async () => {
    const recovery = vectors.keys.recovery.publicKey
    const endorsement = vectors.links.recoveryEndorsement
    expect(await ConfigSignature.verifyLink("recovery", vectors.deploymentId, endorsement, recovery)).toBe(true)
    expect(await ConfigSignature.verifyLink("config", vectors.deploymentId, endorsement, recovery)).toBe(false)
    expect(await ConfigSignature.verifyLink("recovery-rotation", vectors.deploymentId, endorsement, recovery)).toBe(
      false,
    )
    expect(await ConfigSignature.verifyLink("recovery", vectors.foreignDeploymentId, endorsement, recovery)).toBe(false)
    expect(
      await ConfigSignature.verifyLink(
        "recovery",
        vectors.deploymentId,
        endorsement,
        vectors.keys.foreignRecovery.publicKey,
      ),
    ).toBe(false)
    expect(
      await ConfigSignature.verifyLink(
        "recovery",
        vectors.deploymentId,
        { ...endorsement, kid: vectors.keys.oldSigning.kid },
        recovery,
      ),
    ).toBe(false)
    expect(
      await ConfigSignature.verifyLink(
        "recovery-rotation",
        vectors.deploymentId,
        vectors.links.recoveryRotation,
        recovery,
      ),
    ).toBe(true)
  })
})

describe("recovery endorsement verification cases shared with the engine", () => {
  for (const entry of vectors.cases) {
    test(entry.name, async () => {
      const result = await verifyCase(entry)
      if (entry.expect.ok) {
        expect(result.ok).toBe(true)
        if (!result.ok) return
        expect(result.anchor.keys.map((k) => k.kid)).toEqual(
          (entry.expect.anchorKeys ?? []).map((name) => key(name).kid),
        )
        expect(result.anchor.recovery ?? null).toEqual(
          entry.expect.anchorRecovery ? key(entry.expect.anchorRecovery) : null,
        )
      } else {
        expect(result).toEqual({ ok: false, reason: entry.expect.reason as ConfigSignature.FailureReason })
      }
    })
  }

  test("every case names a header and keys that exist", () => {
    for (const entry of vectors.cases) {
      expect(vectors.headers[entry.header as HeaderName]).toBeString()
      for (const name of entry.anchor.keys) expect(key(name)).toBeDefined()
    }
  })
})

describe("recovery key on freshly signed responses", () => {
  test("a rebuilt console signing key endorsed by the recovery key is trusted only through the pinned recovery key", async () => {
    const recovery = await ConfigSignature.generateKeyPair()
    const oldSigning = await ConfigSignature.generateKeyPair()
    const rebuilt = await ConfigSignature.generateKeyPair()
    const deploymentId = vectors.deploymentId
    const endorsement = await ConfigSignature.endorse({
      endorserKey: await ConfigSignature.importPrivateKey(recovery.privateKeyPkcs8),
      endorserKid: recovery.kid,
      tenantId: deploymentId,
      subject: { kid: rebuilt.kid, publicKey: rebuilt.publicKey },
      domain: "recovery",
    })
    const recoveryPublic = { kid: recovery.kid, publicKey: recovery.publicKey }
    const header = await ConfigSignature.sign({
      privateKey: await ConfigSignature.importPrivateKey(rebuilt.privateKeyPkcs8),
      kid: rebuilt.kid,
      typ: "config",
      tenantId: deploymentId,
      userId: vectors.userId,
      version: "v1",
      rawBody: vectors.configBody,
      chain: [endorsement],
      recovery: recoveryPublic,
    })
    const pinned: ConfigSignature.TrustAnchor = {
      v: 1,
      tenantId: deploymentId,
      keys: [{ kid: oldSigning.kid, publicKey: oldSigning.publicKey }],
      recovery: recoveryPublic,
    }
    const accepted = await ConfigSignature.verify({
      header,
      rawBody: vectors.configBody,
      typ: "config",
      anchor: pinned,
    })
    expect(accepted.ok).toBe(true)
    if (accepted.ok) {
      expect(accepted.anchor.keys).toEqual([{ kid: rebuilt.kid, publicKey: rebuilt.publicKey }])
      expect(accepted.anchor.recovery).toEqual(recoveryPublic)
      expect(accepted.envelope.recovery).toEqual(recoveryPublic)
    }
    const withoutRecovery = await ConfigSignature.verify({
      header,
      rawBody: vectors.configBody,
      typ: "config",
      anchor: { v: 1, tenantId: deploymentId, keys: pinned.keys },
    })
    expect(withoutRecovery).toEqual({ ok: false, reason: "unknown-key" })
  })

  test("a malformed recovery field makes the envelope malformed", async () => {
    const signer = await ConfigSignature.generateKeyPair()
    const header = await ConfigSignature.sign({
      privateKey: await ConfigSignature.importPrivateKey(signer.privateKeyPkcs8),
      kid: signer.kid,
      typ: "config",
      tenantId: vectors.deploymentId,
      userId: vectors.userId,
      version: "v1",
      rawBody: vectors.configBody,
      recovery: { kid: signer.kid, publicKey: signer.publicKey, endorsedBy: signer.kid } as never,
    })
    const result = await ConfigSignature.verify({
      header,
      rawBody: vectors.configBody,
      typ: "config",
      anchor: { v: 1, tenantId: vectors.deploymentId, keys: [{ kid: signer.kid, publicKey: signer.publicKey }] },
    })
    expect(result).toEqual({ ok: false, reason: "malformed-envelope" })
  })

  test("a stored anchor with a recovery key round-trips through parseAnchor", () => {
    const anchor = anchorFor(vectors.cases[0]!.anchor)
    expect(ConfigSignature.parseAnchor(JSON.stringify(anchor))).toEqual(anchor)
  })
})
