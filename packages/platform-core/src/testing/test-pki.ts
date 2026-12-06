import "reflect-metadata"
import { X509Certificate as NodeX509Certificate, createPrivateKey, createPublicKey, type KeyObject } from "node:crypto"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import {
  AuthorityKeyIdentifierExtension,
  BasicConstraintsExtension,
  ExtendedKeyUsage,
  ExtendedKeyUsageExtension,
  KeyUsageFlags,
  KeyUsagesExtension,
  PemConverter,
  SubjectAlternativeNameExtension,
  SubjectKeyIdentifierExtension,
  X509Certificate,
  X509CertificateGenerator,
  type JsonGeneralName,
} from "@peculiar/x509"

const KEY_ALGORITHM = { name: "ECDSA", namedCurve: "P-256" } as const
const SIGNING_ALGORITHM: SigningAlgorithm = { name: "ECDSA", hash: "SHA-256" }
const AUTHORITY_LIFETIME_MS = 2 * 24 * 60 * 60 * 1000
const SERIAL_BYTES = 16

export interface ValidityWindow {
  notBefore: Date
  notAfter: Date
}

export type SigningAlgorithm =
  | { readonly name: "ECDSA"; readonly hash: "SHA-256" | "SHA-384" | "SHA-512" }
  | { readonly name: "RSASSA-PKCS1-v1_5"; readonly hash: "SHA-256" }

export interface PkiIdentity {
  name: string
  certPem: string
  keyPem: string
  keys: CryptoKeyPair
  signingAlgorithm: SigningAlgorithm
}

export type SubjectAltName = JsonGeneralName

export type TlsRole = "serverAuth" | "clientAuth"

const TLS_ROLE_OIDS: Record<TlsRole, ExtendedKeyUsage> = {
  serverAuth: ExtendedKeyUsage.serverAuth,
  clientAuth: ExtendedKeyUsage.clientAuth,
}

const BOTH_TLS_ROLES: readonly TlsRole[] = ["serverAuth", "clientAuth"]

export interface LeafRequest {
  name: string
  issuer: PkiIdentity
  subjectAltNames: readonly SubjectAltName[]
  validity: ValidityWindow
  extendedKeyUsages?: readonly TlsRole[]
}

export function validFor(durationMs: number, from: Date = new Date()): ValidityWindow {
  return { notBefore: from, notAfter: new Date(from.getTime() + durationMs) }
}

function randomSerialNumber(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(SERIAL_BYTES))
  const positive = [bytes[0]! & 0x7f || 0x01, ...bytes.slice(1)]
  return positive.map((byte) => byte.toString(16).padStart(2, "0")).join("")
}

async function generateKeys(): Promise<CryptoKeyPair> {
  return crypto.subtle.generateKey(KEY_ALGORITHM, true, ["sign", "verify"])
}

async function privateKeyPem(keys: CryptoKeyPair): Promise<string> {
  const pkcs8 = await crypto.subtle.exportKey("pkcs8", keys.privateKey)
  return `${PemConverter.encode(pkcs8, "PRIVATE KEY")}\n`
}

export async function createCertificateAuthority(
  name: string,
  validity: ValidityWindow = validFor(AUTHORITY_LIFETIME_MS),
  subjectAltNames: readonly SubjectAltName[] = [],
): Promise<PkiIdentity> {
  const keys = await generateKeys()
  const cert = await X509CertificateGenerator.createSelfSigned({
    serialNumber: randomSerialNumber(),
    name: `CN=${name}`,
    notBefore: validity.notBefore,
    notAfter: validity.notAfter,
    keys,
    signingAlgorithm: SIGNING_ALGORITHM,
    extensions: [
      new BasicConstraintsExtension(true, undefined, true),
      new KeyUsagesExtension(KeyUsageFlags.keyCertSign | KeyUsageFlags.cRLSign | KeyUsageFlags.digitalSignature, true),
      await SubjectKeyIdentifierExtension.create(keys.publicKey),
      ...(subjectAltNames.length > 0 ? [new SubjectAlternativeNameExtension([...subjectAltNames])] : []),
    ],
  })
  return {
    name,
    certPem: `${cert.toString("pem")}\n`,
    keyPem: await privateKeyPem(keys),
    keys,
    signingAlgorithm: SIGNING_ALGORITHM,
  }
}

export async function issueLeafCertificate(request: LeafRequest): Promise<PkiIdentity> {
  const keys = await generateKeys()
  const cert = await X509CertificateGenerator.create({
    serialNumber: randomSerialNumber(),
    subject: `CN=${request.name}`,
    issuer: new X509Certificate(request.issuer.certPem).subjectName,
    notBefore: request.validity.notBefore,
    notAfter: request.validity.notAfter,
    publicKey: keys.publicKey,
    signingKey: request.issuer.keys.privateKey,
    signingAlgorithm: request.issuer.signingAlgorithm,
    extensions: [
      new BasicConstraintsExtension(false, undefined, true),
      new KeyUsagesExtension(KeyUsageFlags.digitalSignature | KeyUsageFlags.keyAgreement, true),
      new ExtendedKeyUsageExtension((request.extendedKeyUsages ?? BOTH_TLS_ROLES).map((role) => TLS_ROLE_OIDS[role])),
      new SubjectAlternativeNameExtension([...request.subjectAltNames]),
      await SubjectKeyIdentifierExtension.create(keys.publicKey),
      await AuthorityKeyIdentifierExtension.create(request.issuer.keys.publicKey),
    ],
  })
  return {
    name: request.name,
    certPem: `${cert.toString("pem")}\n`,
    keyPem: await privateKeyPem(keys),
    keys,
    signingAlgorithm: SIGNING_ALGORITHM,
  }
}

export function writePkiIdentity(dir: string, fileName: string, identity: PkiIdentity): void {
  writeFileSync(join(dir, `${fileName}.pem`), identity.certPem)
  writeFileSync(join(dir, `${fileName}.key`), identity.keyPem, { mode: 0o600 })
}

type AuthorityKeyProfile = {
  readonly importParams:
    | { readonly name: "RSASSA-PKCS1-v1_5"; readonly hash: "SHA-256" }
    | { readonly name: "ECDSA"; readonly namedCurve: "P-256" | "P-384" | "P-521" }
  readonly signingAlgorithm: SigningAlgorithm
}

const EC_CURVE_PROFILES: Readonly<Record<string, AuthorityKeyProfile>> = {
  prime256v1: {
    importParams: { name: "ECDSA", namedCurve: "P-256" },
    signingAlgorithm: { name: "ECDSA", hash: "SHA-256" },
  },
  secp384r1: {
    importParams: { name: "ECDSA", namedCurve: "P-384" },
    signingAlgorithm: { name: "ECDSA", hash: "SHA-384" },
  },
  secp521r1: {
    importParams: { name: "ECDSA", namedCurve: "P-521" },
    signingAlgorithm: { name: "ECDSA", hash: "SHA-512" },
  },
}

const RSA_PROFILE: AuthorityKeyProfile = {
  importParams: { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
  signingAlgorithm: { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
}

function authorityKeyProfile(key: KeyObject): AuthorityKeyProfile {
  if (key.asymmetricKeyType === "rsa") return RSA_PROFILE
  const curve = key.asymmetricKeyDetails?.namedCurve
  const ecProfile = key.asymmetricKeyType === "ec" && curve ? EC_CURVE_PROFILES[curve] : undefined
  if (ecProfile) return ecProfile
  const described = key.asymmetricKeyType === "ec" ? `ec (${curve ?? "unknown curve"})` : key.asymmetricKeyType
  throw new Error(`Unsupported authority key type "${described}": use an RSA key or an EC key on P-256, P-384 or P-521`)
}

async function importAuthorityKeys(
  certPem: string,
  keyPem: string,
): Promise<{ keys: CryptoKeyPair; signingAlgorithm: SigningAlgorithm }> {
  const privateKeyObject = createPrivateKey(keyPem)
  const profile = authorityKeyProfile(privateKeyObject)
  const spki = createPublicKey(privateKeyObject).export({ type: "spki", format: "der" })
  const certificateSpki = new NodeX509Certificate(certPem).publicKey.export({ type: "spki", format: "der" })
  if (!spki.equals(certificateSpki)) throw new Error("Authority private key does not match its certificate")
  const pkcs8 = privateKeyObject.export({ type: "pkcs8", format: "der" })
  const privateKey = await crypto.subtle.importKey("pkcs8", pkcs8, profile.importParams, false, ["sign"])
  const publicKey = await crypto.subtle.importKey("spki", spki, profile.importParams, true, ["verify"])
  return { keys: { privateKey, publicKey }, signingAlgorithm: profile.signingAlgorithm }
}

export async function loadPkiIdentity(dir: string, fileName: string): Promise<PkiIdentity> {
  const certPem = readFileSync(join(dir, `${fileName}.pem`), "utf8")
  const keyPem = readFileSync(join(dir, `${fileName}.key`), "utf8")
  const { keys, signingAlgorithm } = await importAuthorityKeys(certPem, keyPem)
  return { name: new X509Certificate(certPem).subject, certPem, keyPem, keys, signingAlgorithm }
}
