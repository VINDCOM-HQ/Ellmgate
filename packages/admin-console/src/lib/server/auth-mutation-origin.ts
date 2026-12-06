import { env } from "#runtime-env"
import { configuredAdditionalOrigins } from "#lib/server/configured-origins.ts"

function parseAdminConsoleOrigin(value: string): string | null {
  if (!URL.canParse(value)) return null
  const url = new URL(value)
  if (url.protocol !== "https:" && url.protocol !== "http:") return null
  return url.origin
}

function developmentOrigins(): string[] {
  if (process.env.NODE_ENV !== "development") return []
  return [
    "http://localhost:1420",
    "http://localhost:3000",
    "http://localhost:5000",
    "http://localhost:5173",
    "http://localhost:4455",
    "http://127.0.0.1:3000",
    "http://127.0.0.1:5000",
    "http://127.0.0.1:4455",
  ]
}

export function allowedAuthMutationOrigins(): Set<string> {
  const origins = new Set<string>()
  const adminOrigin = parseAdminConsoleOrigin(env().ADMIN_CONSOLE_URL)
  if (adminOrigin) origins.add(adminOrigin)
  origins.add("tauri://localhost")
  for (const entry of configuredAdditionalOrigins()) {
    origins.add(entry)
  }
  for (const entry of developmentOrigins()) {
    origins.add(entry)
  }
  return origins
}

export function isAllowedAuthMutationOrigin(request: Request): boolean {
  const origin = request.headers.get("Origin")
  if (!origin || origin === "null") return false
  return allowedAuthMutationOrigins().has(origin)
}
