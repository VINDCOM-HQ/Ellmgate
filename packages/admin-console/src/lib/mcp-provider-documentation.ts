const MAX_DOCUMENTATION_URL_LENGTH = 2048

export function readMcpProviderDocumentationUrl(value: unknown): string | null {
  if (typeof value !== "string") return null
  const candidate = value.trim()
  if (candidate.length === 0 || candidate.length > MAX_DOCUMENTATION_URL_LENGTH) return null
  try {
    const parsed = new URL(candidate)
    if (parsed.protocol !== "https:") return null
    if (parsed.username.length > 0 || parsed.password.length > 0) return null
    return parsed.toString()
  } catch {
    return null
  }
}
