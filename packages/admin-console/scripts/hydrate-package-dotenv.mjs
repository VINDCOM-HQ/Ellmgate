import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { parse } from "dotenv"

const IDENTITY_ENV_VAR_NAMES = [
  "SSO_PROVIDER",
  "SSO_CLIENT_ID",
  "SSO_CLIENT_SECRET",
  "SSO_TENANT_ID",
  "SSO_DOMAIN",
  "SSO_DISCOVERY_URL",
  "SSO_SCOPES",
  "SSO_CLAIM_USER_ID",
  "SSO_CLAIM_EMAIL",
  "SSO_CLAIM_GROUPS",
  "SSO_ADDITIONAL_AUDIENCES",
  "SSO_AGENT_CLIENT_IDS",
]

const ASSIGN_LINE = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/

function envFileNames(mode) {
  return [".env", ".env.local", `.env.${mode}`, `.env.${mode}.local`]
}

function collectAssignedKeysFromText(text) {
  const keys = new Set()
  for (const line of text.split("\n")) {
    const t = line.trim()
    if (!t || t.startsWith("#")) continue
    const m = ASSIGN_LINE.exec(t)
    if (m) keys.add(m[1])
  }
  return keys
}

export function hydratePackageDotenvFromDisk(packageRoot) {
  const disabled = process.env.ADMIN_CONSOLE_DOTENV_DISABLED?.trim().toLowerCase()
  if (disabled === "1" || disabled === "true") {
    return
  }
  const mode = process.env.NODE_ENV === "production" ? "production" : "development"
  const names = envFileNames(mode)
  if (!names.some((n) => existsSync(join(packageRoot, n)))) {
    return
  }

  let merged = {}
  for (const n of names) {
    const p = join(packageRoot, n)
    if (!existsSync(p)) continue
    const parsed = parse(readFileSync(p, "utf-8"))
    merged = { ...merged, ...parsed }
  }

  for (const [k, v] of Object.entries(merged)) {
    process.env[k] = v
  }

  const assigned = new Set()
  for (const n of names) {
    const p = join(packageRoot, n)
    if (!existsSync(p)) continue
    const text = readFileSync(p, "utf-8")
    for (const k of collectAssignedKeysFromText(text)) {
      assigned.add(k)
    }
  }

  for (const k of IDENTITY_ENV_VAR_NAMES) {
    if (!assigned.has(k)) {
      delete process.env[k]
    }
  }
}
