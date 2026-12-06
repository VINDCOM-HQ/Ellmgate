import "reflect-metadata"
import { afterAll, describe, expect, it } from "bun:test"
import { X509Certificate, createPrivateKey, createPublicKey, generateKeyPairSync, type KeyObject } from "node:crypto"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import {
  createCertificateAuthority,
  issueLeafCertificate,
  loadPkiIdentity,
  validFor,
  writePkiIdentity,
} from "./test-pki"
import { createScratchDirSync, removeScratchDirSync, type ScratchDir } from "./scratch-dir"
import {
  BasicConstraintsExtension,
  SubjectAlternativeNameExtension,
  X509CertificateGenerator,
  X509Certificate as PeculiarCertificate,
} from "@peculiar/x509"

const HOUR_MS = 60 * 60 * 1000
const dirs: ScratchDir[] = []

function scratchDir(): string {
  const dir = createScratchDirSync("ephemeral-pki")
  dirs.push(dir)
  return dir.path
}

afterAll(() => {
  for (const dir of dirs) removeScratchDirSync(dir)
})

type OperatorKey = {
  readonly privateKey: KeyObject
  readonly importParams:
    | { readonly name: "RSASSA-PKCS1-v1_5"; readonly hash: "SHA-256" }
    | { readonly name: "ECDSA"; readonly namedCurve: "P-384" }
  readonly signingAlgorithm:
    | { readonly name: "RSASSA-PKCS1-v1_5"; readonly hash: "SHA-256" }
    | { readonly name: "ECDSA"; readonly hash: "SHA-384" }
  readonly pemFormat: "pkcs1" | "sec1" | "pkcs8"
}

function operatorKey(kind: "rsa" | "ec-p384"): OperatorKey {
  if (kind === "rsa") {
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 })
    const params = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" } as const
    return { privateKey, importParams: params, signingAlgorithm: params, pemFormat: "pkcs1" }
  }
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-384" })
  return {
    privateKey,
    importParams: { name: "ECDSA", namedCurve: "P-384" },
    signingAlgorithm: { name: "ECDSA", hash: "SHA-384" },
    pemFormat: "sec1",
  }
}

async function writeOperatorAuthority(dir: string, fileName: string, key: OperatorKey): Promise<string> {
  const pkcs8 = key.privateKey.export({ type: "pkcs8", format: "der" })
  const spki = createPublicKey(key.privateKey).export({ type: "spki", format: "der" })
  const keys = {
    privateKey: await crypto.subtle.importKey("pkcs8", pkcs8, key.importParams, false, ["sign"]),
    publicKey: await crypto.subtle.importKey("spki", spki, key.importParams, true, ["verify"]),
  }
  const cert = await X509CertificateGenerator.createSelfSigned({
    name: "CN=operator-ca, O=Operator",
    keys,
    signingAlgorithm: key.signingAlgorithm,
    extensions: [new BasicConstraintsExtension(true, undefined, true)],
  })
  writeFileSync(join(dir, `${fileName}.pem`), cert.toString("pem"))
  writeFileSync(join(dir, `${fileName}.key`), key.privateKey.export({ type: key.pemFormat, format: "pem" }))
  return cert.toString("pem")
}

describe("ephemeral test PKI", () => {
  it("creates a self-signed certificate authority that can sign certificates", async () => {
    const ca = await createCertificateAuthority("trustedca")
    const parsed = new X509Certificate(ca.certPem)
    expect(parsed.ca).toBe(true)
    expect(parsed.subject).toBe("CN=trustedca")
    expect(parsed.issuer).toBe("CN=trustedca")
    expect(parsed.verify(parsed.publicKey)).toBe(true)
  })

  it("issues a leaf with the requested SANs, issuer chain and exact validity window", async () => {
    const ca = await createCertificateAuthority("trustedca")
    const notBefore = new Date("2020-01-01T00:00:00.000Z")
    const notAfter = new Date("2020-01-02T00:00:00.000Z")
    const leaf = await issueLeafCertificate({
      name: "expired",
      issuer: ca,
      subjectAltNames: [
        { type: "dns", value: "localhost" },
        { type: "ip", value: "127.0.0.1" },
      ],
      validity: { notBefore, notAfter },
    })
    const parsed = new X509Certificate(leaf.certPem)
    const issuer = new X509Certificate(ca.certPem)
    expect(parsed.ca).toBe(false)
    expect(parsed.subject).toBe("CN=expired")
    expect(parsed.checkIssued(issuer)).toBe(true)
    expect(parsed.verify(issuer.publicKey)).toBe(true)
    expect(parsed.subjectAltName).toBe("DNS:localhost, IP Address:127.0.0.1")
    expect(Date.parse(parsed.validFrom)).toBe(notBefore.getTime())
    expect(Date.parse(parsed.validTo)).toBe(notAfter.getTime())
  })

  it("does not chain a leaf to an authority that did not sign it", async () => {
    const trusted = await createCertificateAuthority("trustedca")
    const rogue = await createCertificateAuthority("rogueca")
    const leaf = await issueLeafCertificate({
      name: "rogue",
      issuer: rogue,
      subjectAltNames: [{ type: "dns", value: "localhost" }],
      validity: validFor(HOUR_MS),
    })
    const parsed = new X509Certificate(leaf.certPem)
    expect(parsed.verify(new X509Certificate(trusted.certPem).publicKey)).toBe(false)
  })

  it("exports a PKCS#8 private key that matches the certificate public key", async () => {
    const ca = await createCertificateAuthority("trustedca")
    const leaf = await issueLeafCertificate({
      name: "good",
      issuer: ca,
      subjectAltNames: [{ type: "dns", value: "localhost" }],
      validity: validFor(HOUR_MS),
    })
    expect(leaf.keyPem).toContain("-----BEGIN PRIVATE KEY-----")
    const fromKey = createPublicKey(createPrivateKey(leaf.keyPem)).export({ type: "spki", format: "der" })
    const fromCert = new X509Certificate(leaf.certPem).publicKey.export({ type: "spki", format: "der" })
    expect(Buffer.compare(fromKey, fromCert)).toBe(0)
  })

  it("gives every certificate a distinct positive serial number", async () => {
    const ca = await createCertificateAuthority("trustedca")
    const issue = (name: string) =>
      issueLeafCertificate({
        name,
        issuer: ca,
        subjectAltNames: [{ type: "dns", value: "localhost" }],
        validity: validFor(HOUR_MS),
      })
    const serials = (await Promise.all(["a", "b", "c"].map(issue))).map(
      (identity) => new X509Certificate(identity.certPem).serialNumber,
    )
    expect(new Set(serials).size).toBe(3)
    for (const serial of serials) expect(Number.parseInt(serial.slice(0, 2), 16)).toBeLessThan(0x80)
  })

  it("validFor starts now and lasts exactly the requested duration", () => {
    const before = Date.now()
    const window = validFor(24 * HOUR_MS)
    const after = Date.now()
    expect(window.notBefore.getTime()).toBeGreaterThanOrEqual(before - 1000)
    expect(window.notBefore.getTime()).toBeLessThanOrEqual(after)
    expect(window.notAfter.getTime() - window.notBefore.getTime()).toBe(24 * HOUR_MS)
  })

  it("writes <name>.pem and <name>.key for file-based consumers", async () => {
    const dir = scratchDir()
    const ca = await createCertificateAuthority("trustedca")
    writePkiIdentity(dir, "trustedca", ca)
    expect(readFileSync(join(dir, "trustedca.pem"), "utf8")).toBe(ca.certPem)
    expect(readFileSync(join(dir, "trustedca.key"), "utf8")).toBe(ca.keyPem)
  })

  it("carries a URI SAN for workload identities", async () => {
    const ca = await createCertificateAuthority("trustedca")
    const leaf = await issueLeafCertificate({
      name: "gateway",
      issuer: ca,
      subjectAltNames: [{ type: "url", value: "spiffe://qualification.invalid/workload/gateway" }],
      validity: validFor(HOUR_MS),
    })
    expect(new X509Certificate(leaf.certPem).subjectAltName).toBe("URI:spiffe://qualification.invalid/workload/gateway")
  })

  it("permits both TLS roles by default and exactly the requested roles when narrowed", async () => {
    const ca = await createCertificateAuthority("trustedca")
    const issue = (usages?: readonly ("serverAuth" | "clientAuth")[]) =>
      issueLeafCertificate({
        name: "leaf",
        issuer: ca,
        subjectAltNames: [{ type: "dns", value: "localhost" }],
        validity: validFor(HOUR_MS),
        ...(usages ? { extendedKeyUsages: usages } : {}),
      })
    const SERVER_AUTH = "1.3.6.1.5.5.7.3.1"
    const CLIENT_AUTH = "1.3.6.1.5.5.7.3.2"
    expect(new X509Certificate((await issue()).certPem).keyUsage).toEqual([SERVER_AUTH, CLIENT_AUTH])
    expect(new X509Certificate((await issue(["clientAuth"])).certPem).keyUsage).toEqual([CLIENT_AUTH])
    expect(new X509Certificate((await issue(["serverAuth"])).certPem).keyUsage).toEqual([SERVER_AUTH])
  })

  it("loads an authority back from the files it was written to", async () => {
    const dir = scratchDir()
    const ca = await createCertificateAuthority("trusted-qualification-ca")
    writePkiIdentity(dir, "trusted-ca", ca)
    const loaded = await loadPkiIdentity(dir, "trusted-ca")
    expect(loaded.name).toBe("CN=trusted-qualification-ca")
    const leaf = await issueLeafCertificate({
      name: "replacement",
      issuer: loaded,
      subjectAltNames: [{ type: "dns", value: "localhost" }],
      validity: validFor(HOUR_MS),
    })
    expect(new X509Certificate(leaf.certPem).verify(new X509Certificate(ca.certPem).publicKey)).toBe(true)
    expect(new X509Certificate(leaf.certPem).checkIssued(new X509Certificate(ca.certPem))).toBe(true)
  })

  it("can give a self-signed authority a SAN so it doubles as a pinned server certificate", async () => {
    const ca = await createCertificateAuthority("pinned.test", validFor(HOUR_MS), [
      { type: "dns", value: "pinned.test" },
    ])
    const parsed = new X509Certificate(ca.certPem)
    expect(parsed.ca).toBe(true)
    expect(parsed.subjectAltName).toBe("DNS:pinned.test")
    expect(parsed.checkHost("pinned.test")).toBe("pinned.test")
  })

  it("encodes a SAN value containing a comma as one GeneralName, never as two", async () => {
    const ca = await createCertificateAuthority("trustedca")
    const forged = "spiffe://qualification.invalid/workload/gateway"
    const leaf = await issueLeafCertificate({
      name: "smuggled",
      issuer: ca,
      subjectAltNames: [
        { type: "url", value: `https://evil.test/a,URI:${forged}` },
        { type: "email", value: `evil@x.test,URI:${forged}` },
      ],
      validity: validFor(HOUR_MS),
    })
    expect(new X509Certificate(leaf.certPem).subjectAltName).toBe(
      `URI:"https://evil.test/a\\u002cURI:${forged}", email:"evil@x.test\\u002cURI:${forged}"`,
    )
    const der = new PeculiarCertificate(leaf.certPem).getExtension(SubjectAlternativeNameExtension)
    expect(der?.names.toJSON()).toEqual([
      { type: "url", value: `https://evil.test/a,URI:${forged}` },
      { type: "email", value: `evil@x.test,URI:${forged}` },
    ])
  })

  for (const kind of ["rsa", "ec-p384"] as const) {
    it(`loads an operator ${kind} authority in its legacy PEM format and issues leaves it signs`, async () => {
      const dir = scratchDir()
      const caPem = await writeOperatorAuthority(dir, "operator-ca", operatorKey(kind))
      const loaded = await loadPkiIdentity(dir, "operator-ca")
      expect(loaded.name).toBe("CN=operator-ca, O=Operator")
      const leaf = await issueLeafCertificate({
        name: "replacement",
        issuer: loaded,
        subjectAltNames: [{ type: "dns", value: "localhost" }],
        validity: validFor(HOUR_MS),
      })
      const parsed = new X509Certificate(leaf.certPem)
      expect(parsed.checkIssued(new X509Certificate(caPem))).toBe(true)
      expect(parsed.verify(new X509Certificate(caPem).publicKey)).toBe(true)
    })
  }

  it("refuses an authority key type it cannot sign with, naming the type", async () => {
    const dir = scratchDir()
    const ca = await createCertificateAuthority("trusted-qualification-ca")
    writePkiIdentity(dir, "operator-ca", ca)
    const { privateKey } = generateKeyPairSync("ed25519")
    writeFileSync(join(dir, "operator-ca.key"), privateKey.export({ type: "pkcs8", format: "pem" }))
    await expect(loadPkiIdentity(dir, "operator-ca")).rejects.toThrow(/unsupported.*ed25519/i)
  })

  it("refuses an authority whose key does not belong to its certificate", async () => {
    const dir = scratchDir()
    const ca = await createCertificateAuthority("trusted-qualification-ca")
    const other = await createCertificateAuthority("other-ca")
    writePkiIdentity(dir, "operator-ca", { ...ca, keyPem: other.keyPem })
    await expect(loadPkiIdentity(dir, "operator-ca")).rejects.toThrow(/does not match/i)
  })
})
