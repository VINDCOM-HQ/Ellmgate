const ENV_EXAMPLE_PLACEHOLDERS = new Set([
  "your-tenant-uuid-here",
  "your-client-uuid-here",
  "your-client-secret-here",
  "your-sso-client-id",
  "your-sso-client-secret",
])

function trimEnvRecord(raw: Record<string, string | undefined>): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {}
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v !== "string") {
      out[k] = v
      continue
    }
    const t = v.trim()
    out[k] = t === "" ? undefined : t
  }
  return out
}

function stripPlaceholderSso(env: Record<string, string | undefined>): Record<string, string | undefined> {
  const out = { ...env }
  for (const key of ["SSO_CLIENT_ID", "SSO_CLIENT_SECRET", "SSO_TENANT_ID"] as const) {
    const val = out[key]
    if (val && ENV_EXAMPLE_PLACEHOLDERS.has(val)) {
      out[key] = undefined
    }
  }
  return out
}

export function normalizePrivateEnv(raw: Record<string, string | undefined>): Record<string, string | undefined> {
  return stripPlaceholderSso(trimEnvRecord(raw))
}
