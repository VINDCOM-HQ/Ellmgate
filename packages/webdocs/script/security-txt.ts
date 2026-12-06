import { mkdirSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import site from "../config.mjs"

export const SECURITY_TXT_PATH = "/.well-known/security.txt"
export const SECURITY_TXT_LIFETIME_DAYS = 364

const DAY_MS = 24 * 60 * 60 * 1000

export interface SecurityTxtSite {
  readonly siteUrl: string
  readonly contacts: readonly string[]
  readonly policyUrl: string
}

export const DOCS_SECURITY_TXT: SecurityTxtSite = {
  siteUrl: site.url,
  contacts: [site.securityPolicyUrl],
  policyUrl: site.securityPolicyUrl,
}

function httpsUrl(value: string): URL {
  const url = new URL(value)
  if (url.protocol !== "https:") throw new Error(`${value} is not an https URL`)
  return url
}

function contactUri(value: string): string {
  const url = new URL(value)
  if (url.protocol !== "https:" && url.protocol !== "mailto:") {
    throw new Error(`${value} is not an https or mailto URI`)
  }
  return url.toString()
}

export function buildSecurityTxt(target: SecurityTxtSite, builtAt: Date): string {
  if (target.contacts.length === 0) throw new Error("security.txt needs at least one contact")
  const expires = new Date(builtAt.getTime() + SECURITY_TXT_LIFETIME_DAYS * DAY_MS)
  const lines = [
    ...target.contacts.map((contact) => `Contact: ${contactUri(contact)}`),
    `Expires: ${expires.toISOString()}`,
    "Preferred-Languages: en",
    `Canonical: ${new URL(SECURITY_TXT_PATH, httpsUrl(target.siteUrl)).toString()}`,
    `Policy: ${httpsUrl(target.policyUrl).toString()}`,
  ]
  return `${lines.join("\n")}\n`
}

export function writeSecurityTxt(distDir: string, target: SecurityTxtSite, builtAt: Date): string {
  const file = join(resolve(distDir), SECURITY_TXT_PATH)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, buildSecurityTxt(target, builtAt), "utf8")
  return file
}
