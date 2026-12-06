const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
const LENIENT_LABEL = /^[a-z0-9_-]{1,63}$/
const DOTTED_IPV4 = /^[0-9]{1,3}(?:\.[0-9]{1,3}){3}$/
const NUMERIC_LABEL = /^[0-9]+$/
const REJECTED_CHARACTERS = /[\s/\\?#@:%[\]<>"'`^{}|*,;=!$&()+~]/
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/
const MAX_HOSTNAME_LENGTH = 253
const MAX_INPUT_LENGTH = 1024
const WWW_PREFIX = "www."

export function isValidAsciiHostname(value: string): boolean {
  if (value.length === 0 || value.length > MAX_HOSTNAME_LENGTH) return false
  const labels = value.split(".")
  const last = labels[labels.length - 1] ?? ""
  if (NUMERIC_LABEL.test(last)) return false
  return labels.every((label) => LABEL.test(label))
}

export function toAsciiHostname(raw: string): string | null {
  const trimmed = raw.trim().toLowerCase().replace(/\.+$/, "")
  if (trimmed.length === 0 || trimmed.length > MAX_INPUT_LENGTH) return null
  if (CONTROL_CHARACTERS.test(trimmed) || REJECTED_CHARACTERS.test(trimmed)) return null
  const parsed = parseHostname(trimmed)
  if (parsed === null) return null
  const ascii = parsed.replace(/\.$/, "")
  return isValidAsciiHostname(ascii) ? ascii : null
}

function parseHostname(value: string): string | null {
  try {
    return new URL(`http://${value}/`).hostname
  } catch {
    return null
  }
}

export function stripWww(hostname: string): string {
  if (!hostname.startsWith(WWW_PREFIX)) return hostname
  const rest = hostname.slice(WWW_PREFIX.length)
  return rest.includes(".") ? rest : hostname
}

export function normaliseLookupHost(raw: string): string | null {
  const ascii = toAsciiHostname(raw)
  return ascii === null ? null : stripWww(ascii)
}

export type LookupHost =
  | { readonly kind: "name"; readonly name: string }
  | { readonly kind: "address" }
  | { readonly kind: "unrecognised" }

const ADDRESS: LookupHost = Object.freeze({ kind: "address" })
const UNRECOGNISED: LookupHost = Object.freeze({ kind: "unrecognised" })

function unbracket(value: string): string {
  return value.startsWith("[") && value.endsWith("]") ? value.slice(1, -1) : value
}

function isIpv6Literal(value: string): boolean {
  if (!value.includes(":")) return false
  try {
    return new URL(`http://[${value}]/`).hostname.startsWith("[")
  } catch {
    return false
  }
}

function isLenientHostname(value: string): boolean {
  if (value.length === 0 || value.length > MAX_HOSTNAME_LENGTH) return false
  return value.split(".").every((label) => LENIENT_LABEL.test(label))
}

export function classifyLookupHost(raw: string): LookupHost {
  const trimmed = unbracket(raw.trim().toLowerCase().replace(/\.+$/, "")).replace(/\.+$/, "")
  if (trimmed.length === 0 || trimmed.length > MAX_INPUT_LENGTH) return UNRECOGNISED
  if (isIpv6Literal(trimmed)) return ADDRESS
  if (CONTROL_CHARACTERS.test(trimmed) || REJECTED_CHARACTERS.test(trimmed)) return UNRECOGNISED
  const parsed = parseHostname(trimmed)
  if (parsed === null) return UNRECOGNISED
  const ascii = parsed.replace(/\.$/, "")
  if (ascii.startsWith("[") || DOTTED_IPV4.test(ascii)) return ADDRESS
  return isLenientHostname(ascii) ? { kind: "name", name: stripWww(ascii) } : UNRECOGNISED
}

export function lenientLookupHost(raw: string): string | null {
  const host = classifyLookupHost(raw)
  return host.kind === "name" ? host.name : null
}

export function lookupSuffixes(hostname: string): string[] {
  return hostSuffixes(hostname).filter(isValidAsciiHostname)
}

export function normaliseEntryDomain(raw: string): string | null {
  const host = normaliseLookupHost(raw)
  if (host === null || !host.includes(".")) return null
  return host
}

export function hostSuffixes(hostname: string): string[] {
  const labels = hostname.split(".")
  return labels.map((_, index) => labels.slice(index).join("."))
}

export function isEqualOrUnder(hostname: string, domain: string): boolean {
  return hostname === domain || hostname.endsWith(`.${domain}`)
}
