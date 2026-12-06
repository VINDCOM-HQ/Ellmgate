import { mkdirSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { SECURITY_POLICY_URL } from "../data/nav-items"

export const SECURITY_TXT_PATH = "/.well-known/security.txt"
export const SECURITY_TXT_LIFETIME_DAYS = 364

const DAY_MS = 24 * 60 * 60 * 1000

export interface SecurityTxtSite {
  readonly siteUrl: string
  readonly contacts: readonly string[]
  readonly policyUrl: string
}

export const WEBSITE_SECURITY_TXT: SecurityTxtSite = {
  siteUrl: "https://ellmgate.ai",
  contacts: [SECURITY_POLICY_URL],
  policyUrl: SECURITY_POLICY_URL,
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

export function buildSecurityTxt(site: SecurityTxtSite, builtAt: Date): string {
  if (site.contacts.length === 0) throw new Error("security.txt needs at least one contact")
  const expires = new Date(builtAt.getTime() + SECURITY_TXT_LIFETIME_DAYS * DAY_MS)
  const lines = [
    ...site.contacts.map((contact) => `Contact: ${contactUri(contact)}`),
    `Expires: ${expires.toISOString()}`,
    "Preferred-Languages: en",
    `Canonical: ${new URL(SECURITY_TXT_PATH, httpsUrl(site.siteUrl)).toString()}`,
    `Policy: ${httpsUrl(site.policyUrl).toString()}`,
  ]
  return `${lines.join("\n")}\n`
}

export function writeSecurityTxt(distDir: string, site: SecurityTxtSite, builtAt: Date): string {
  const target = join(resolve(distDir), SECURITY_TXT_PATH)
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, buildSecurityTxt(site, builtAt), "utf8")
  return target
}
