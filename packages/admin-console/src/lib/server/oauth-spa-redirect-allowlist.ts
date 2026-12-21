import { developmentTransport, requireHttpTransport } from "@vindcom/platform-core/http/transport-policy"
import { env } from "#runtime-env"
import { configuredAdditionalOrigins } from "#lib/server/configured-origins.ts"
import { loopbackWebuiOrigins } from "#lib/server/loopback-webui-origins.ts"

export function spaOAuthAllowedOrigins(): Set<string> {
  const origins = new Set<string>()
  try {
    origins.add(new URL(env().ADMIN_CONSOLE_URL).origin)
  } catch {}
  for (const o of configuredAdditionalOrigins()) {
    origins.add(o)
  }
  origins.add("tauri://localhost")
  try {
    for (const origin of loopbackWebuiOrigins(env().ADMIN_CONSOLE_URL)) {
      origins.add(origin)
    }
  } catch {}
  if (developmentTransport()) {
    for (const o of [
      "http://localhost:1420",
      "http://localhost:3000",
      "http://localhost:5173",
      "http://localhost:4455",
      "http://127.0.0.1:4455",
    ]) {
      origins.add(o)
    }
  }
  return origins
}

export function isAllowedSpaOAuthRedirectUri(redirectUri: string): boolean {
  try {
    const u = new URL(redirectUri)
    if (u.pathname !== "/auth/callback") return false
    if (redirectUri !== "tauri://localhost/auth/callback") requireHttpTransport(redirectUri)
    return spaOAuthAllowedOrigins().has(u.origin)
  } catch {
    return false
  }
}

export function isAllowedWebuiRedirectUri(redirectUri: string): boolean {
  if (!URL.canParse(redirectUri)) return false
  const parsed = new URL(redirectUri)
  return parsed.protocol !== "tauri:" && isAllowedSpaOAuthRedirectUri(redirectUri)
}
