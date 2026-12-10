const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1"])

const WEBUI_ORIGINS = ["http://localhost:4455", "http://127.0.0.1:4455"] as const

export function loopbackWebuiOrigins(adminConsoleUrl: string): readonly string[] {
  if (!URL.canParse(adminConsoleUrl)) return []
  const url = new URL(adminConsoleUrl)
  if (url.protocol !== "http:") return []
  if (!LOOPBACK_HOSTS.has(url.hostname.toLowerCase())) return []
  return WEBUI_ORIGINS
}
