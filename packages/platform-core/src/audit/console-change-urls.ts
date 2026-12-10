const EMBEDDED_URL = /[A-Za-z][A-Za-z0-9+.-]{0,31}:\/\/[^\s"'<>]*/g

function withoutSecretParts(candidate: string, masked: string): string {
  const parsed = URL.canParse(candidate) ? new URL(candidate) : null
  if (!parsed) return masked
  const hidden = parsed.username !== "" || parsed.password !== "" || parsed.search !== "" || parsed.hash !== ""
  if (!hidden && !candidate.includes("?") && !candidate.includes("#")) return candidate
  return `${parsed.protocol}//${parsed.host}${parsed.pathname}${masked}`
}

export function redactUrlSecrets(value: string, masked: string): string {
  return value.replace(EMBEDDED_URL, (candidate) => withoutSecretParts(candidate, masked))
}
