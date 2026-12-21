import { developmentTransport } from "@vindcom/platform-core/http/transport-policy"
import { createPrivateKey, X509Certificate } from "node:crypto"
import { readFileSync } from "node:fs"
import { isIP } from "node:net"

const DNS_NAME = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i

export function nativeConsoleTls(env) {
  const { TLS_CERT: cert, TLS_KEY: key, TLS_CA: ca, TLS_HEALTH_SERVER_NAME: healthName } = env
  if (!cert && !key && !ca && !healthName && developmentTransport(env)) return null
  if (!cert || !key) throw new Error("Native Console TLS requires both TLS_CERT and TLS_KEY.")

  let url
  try {
    url = new URL(env.ADMIN_CONSOLE_URL)
  } catch {}
  if (url?.protocol !== "https:" || !url.hostname || url.username || url.password) {
    throw new Error("Native Console TLS requires an HTTPS ADMIN_CONSOLE_URL without credentials.")
  }
  if (healthName && !isIP(healthName) && (healthName.length > 253 || !DNS_NAME.test(healthName))) {
    throw new Error("TLS_HEALTH_SERVER_NAME must be a DNS hostname or an IP address.")
  }
  return { cert, key, ca, hostname: healthName || url.hostname.replace(/^\[|\]$/g, "") }
}

function readTlsFile(path, variable) {
  try {
    return readFileSync(path)
  } catch {
    throw new Error(`${variable} must point to a readable PEM file.`)
  }
}

function parseCertificates(pem, variable) {
  try {
    const text = pem.toString("utf8")
    const pattern = /-----BEGIN CERTIFICATE-----\s+[A-Za-z0-9+/=\s]+-----END CERTIFICATE-----/g
    const certificates = text.match(pattern)
    if (!certificates?.length || text.replace(pattern, "").trim()) throw new Error()
    return certificates.map((certificate) => new X509Certificate(certificate))
  } catch {
    throw new Error(`${variable} must contain one or more valid PEM certificates.`)
  }
}

export function readConsoleTlsCa(path) {
  if (!path) return undefined
  const ca = readTlsFile(path, "TLS_CA")
  parseCertificates(ca, "TLS_CA")
  return ca
}

export function readConsoleTlsOptions(config) {
  if (!config) return null
  const cert = readTlsFile(config.cert, "TLS_CERT")
  const [leaf] = parseCertificates(cert, "TLS_CERT")
  const key = readTlsFile(config.key, "TLS_KEY")
  let matches = false
  try {
    matches = leaf.checkPrivateKey(createPrivateKey(key))
  } catch {}
  if (!matches) throw new Error("TLS_KEY must contain a valid PEM private key matching the first TLS_CERT certificate.")
  return { cert, key, ca: readConsoleTlsCa(config.ca), minVersion: "TLSv1.2" }
}
