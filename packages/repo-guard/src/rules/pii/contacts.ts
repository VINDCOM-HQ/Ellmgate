import { isIPv6 } from "node:net"
import type { TextHit } from "./cards"

export type ContactSettings = {
  readonly safeEmailDomains: readonly string[]
  readonly safeEmails: readonly string[]
  readonly safeUsers: readonly string[]
  readonly fileExtensionTlds: readonly string[]
}

const EMAIL =
  /(?<![\w.%+-])[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9-]{1,63})*\.[A-Za-z]{2,24}(?![\w-])/g
const SAFE_LOCAL_PARTS: ReadonlySet<string> = new Set(["git", "noreply", "no-reply"])
const TRAILER_LINE = /^\s*(?:Co-authored-by|Signed-off-by|Reviewed-by|Acked-by|Tested-by|Reported-by|Helped-by):/im

function domainIsSafe(domain: string, safeDomains: readonly string[]): boolean {
  const lower = domain.toLowerCase()
  return safeDomains.some((safe) => lower === safe || lower.endsWith(`.${safe}`))
}

function lineAt(text: string, index: number): string {
  const start = text.lastIndexOf("\n", index) + 1
  const end = text.indexOf("\n", index)
  return text.slice(start, end === -1 ? text.length : end)
}

export function emailHits(text: string, settings: ContactSettings): TextHit[] {
  const tlds = new Set(settings.fileExtensionTlds)
  const safeEmails = new Set(settings.safeEmails.map((email) => email.toLowerCase()))
  return [...text.matchAll(EMAIL)].flatMap((match) => {
    const email = match[0]
    const [local = "", domain = ""] = email.split("@")
    const tld = domain.slice(domain.lastIndexOf(".") + 1).toLowerCase()
    if (tlds.has(tld) || SAFE_LOCAL_PARTS.has(local.toLowerCase())) return []
    if (safeEmails.has(email.toLowerCase()) || domainIsSafe(domain, settings.safeEmailDomains)) return []
    if (TRAILER_LINE.test(lineAt(text, match.index ?? 0))) return []
    return [
      {
        index: match.index ?? 0,
        length: email.length,
        message: "email address outside the reserved example domains",
        value: email,
      },
    ]
  })
}

const PHONE_AU = /(?<![\w+.\-/#:])(?:\+61[ -]?|\(0[2378]\)[ -]?|0)[2-478](?:[ -]?\d){8}(?![\d\w])/g
const PHONE_E164 = /(?<![\w+.\-/#:])\+[1-9]\d{9,14}(?![\d\w])/g
const FICTIONAL_PHONE =
  /^(?:(?:\+?61|0)[2378]5550\d{4}|(?:\+?61|0)[2378]7010\d{4}|(?:\+?61|0)4915(?:7[0-9]\d{3})|\+?1\d{3}55501\d{2}|\+?15550100\d{2})$/

function phoneDigits(raw: string): string {
  return raw.replace(/[\s()-]/g, "")
}

export function phoneHits(text: string): TextHit[] {
  return [...text.matchAll(PHONE_AU), ...text.matchAll(PHONE_E164)].flatMap((match) => {
    const digits = phoneDigits(match[0])
    if (FICTIONAL_PHONE.test(digits) || /^\+?(\d)\1+$/.test(digits.replace(/^\+?61/, ""))) return []
    const line = lineAt(text, match.index ?? 0)
    if (/\bd="|points="|viewBox=/.test(line)) return []
    return [{ index: match.index ?? 0, length: match[0].length, message: "possible phone number", value: digits }]
  })
}

const IPV4 = /(?<![\w.@-])(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?![\w.-])/g
const SAFE_IPV4 =
  /^(?:0\.|10\.|127\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.|192\.168\.|192\.0\.[02]\.|198\.(?:1[89])\.|198\.51\.100\.|203\.0\.113\.|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|2(?:2[4-9]|[3-5]\d)\.|1\.1\.1\.1$|1\.0\.0\.1$|8\.8\.[48]\.[48]$|9\.9\.9\.9$|149\.112\.112\.112$|208\.67\.22[02]\.22[02]$)/

export function ipv4Hits(text: string): TextHit[] {
  return [...text.matchAll(IPV4)].flatMap((match) =>
    SAFE_IPV4.test(match[0]) || match[0].endsWith(".0")
      ? []
      : [{ index: match.index ?? 0, length: match[0].length, message: "public IPv4 address", value: match[0] }],
  )
}

const IPV6 = /(?<![\w:.])[23][0-9A-Fa-f]{3}(?::[0-9A-Fa-f]{0,4}){2,7}(?![\w:.])/g
const DOCUMENTATION_IPV6_PREFIXES: readonly string[] = ["2001:db8:", "2001:0db8:"]
const PUBLIC_RESOLVERS_IPV6: ReadonlySet<string> = new Set([
  "2001:4860:4860::8888",
  "2001:4860:4860::8844",
  "2606:4700:4700::1111",
  "2606:4700:4700::1001",
  "2620:fe::fe",
  "2620:fe::9",
])

function safeIpv6(value: string): boolean {
  const lower = value.toLowerCase()
  return DOCUMENTATION_IPV6_PREFIXES.some((prefix) => lower.startsWith(prefix)) || PUBLIC_RESOLVERS_IPV6.has(lower)
}

export function ipv6Hits(text: string): TextHit[] {
  return [...text.matchAll(IPV6)].flatMap((match) => {
    const value = match[0]
    if (!isIPv6(value) || safeIpv6(value)) return []
    return [{ index: match.index ?? 0, length: value.length, message: "public IPv6 address", value }]
  })
}

const USER_PATH =
  /(?:\b[A-Za-z]:(?:\\\\|\\|\/)Users(?:\\\\|\\|\/)|(?<![\w.])\/Users\/|(?<![\w.])\/home\/)([A-Za-z0-9._-]{2,64})/g

export function userPathHits(text: string, safeUsers: readonly string[]): TextHit[] {
  const safe = new Set(safeUsers.map((user) => user.toLowerCase()))
  return [...text.matchAll(USER_PATH)].flatMap((match) => {
    const user = match[1] ?? ""
    if (safe.has(user.toLowerCase()) || /^[<${%]/.test(user) || /^x+$/i.test(user)) return []
    return [
      {
        index: match.index ?? 0,
        length: match[0].length,
        message: "a home directory path that names a real user; use a placeholder such as <user>",
        value: user,
      },
    ]
  })
}
