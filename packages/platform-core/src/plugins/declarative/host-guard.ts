export interface HostGuardResult {
  allowed: boolean
  reason?: string
}

const PRIVATE_IPV4 = [/^127\./, /^10\./, /^0\./, /^169\.254\./, /^192\.168\./, /^172\.(1[6-9]|2[0-9]|3[0-1])\./]

export function checkHost(rawUrl: string, allowedHosts: string[]): HostGuardResult {
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    return { allowed: false, reason: "invalid url" }
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return { allowed: false, reason: `unsupported scheme "${url.protocol}"` }
  }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "")
  if (isPrivateHost(host)) {
    return { allowed: false, reason: `host "${host}" is a private or loopback address` }
  }
  if (!matchesAllowlist(host, allowedHosts)) {
    return { allowed: false, reason: `host "${host}" is not on the egress allowlist` }
  }
  return { allowed: true }
}

function isPrivateHost(host: string): boolean {
  if (host === "localhost" || host.endsWith(".localhost")) return true
  if (host === "::1" || host === "0.0.0.0") return true
  if (host.startsWith("fc") || host.startsWith("fd")) return true
  if (host.startsWith("fe80:")) return true
  if (PRIVATE_IPV4.some((re) => re.test(host))) return true
  return false
}

function matchesAllowlist(host: string, allowedHosts: string[]): boolean {
  for (const entry of allowedHosts) {
    const normalized = entry.toLowerCase().trim()
    if (!normalized) continue
    if (normalized.startsWith("*.")) {
      const suffix = normalized.slice(1)
      if (host.endsWith(suffix) && host.length > suffix.length) return true
      continue
    }
    if (host === normalized) return true
  }
  return false
}
