import { requireHttpTransport } from "@vindcom/platform-core/http/transport-policy"
import { existsSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { z } from "zod"
import { redisUrlSatisfiesTlsRequirement } from "../scripts/redis-tls"
import { clearIdentityEnvVarsNotAssignedInFiles } from "./lib/server/clear-identity-env-from-dotenv"
import { getAssignedKeysCached, hasAnyDotenvFileInPackage } from "./lib/server/env-dotenv-assignment-keys"
import { normalizePrivateEnv } from "./lib/server/env-normalize"
import { loadPackageDotenv, packageDotenvDisabled } from "./lib/server/package-dotenv"
import { applyIdentityProviderEnvRules } from "./lib/server/identity-provider-env-rules"
import { gatewayUrlEnvSchema } from "./lib/server/gateway-url-config"

const __dirname = dirname(fileURLToPath(import.meta.url))

export { applyIdentityProviderEnvRules }

function mergeViteImportMetaEnv(): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {}
  const metaEnv = import.meta.env as Record<string, unknown> | undefined
  if (!metaEnv) {
    return out
  }
  for (const key of Object.keys(metaEnv)) {
    const v = metaEnv[key]
    if (v === undefined || v === null) continue
    out[key] = typeof v === "string" ? v : String(v)
  }
  return out
}

const ADMIN_CONSOLE_PKG = "@vindcom/admin-console"

function resolveAdminConsoleRoot(): string {
  let dir = __dirname
  for (let i = 0; i < 20; i++) {
    const pkgPath = join(dir, "package.json")
    if (existsSync(pkgPath)) {
      try {
        const pkg = JSON.parse(readFileSync(pkgPath, "utf-8")) as { name?: string }
        if (pkg.name === ADMIN_CONSOLE_PKG) return dir
      } catch {}
    }
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }

  const cwd = process.cwd()
  try {
    const pkgPath = join(cwd, "package.json")
    if (existsSync(pkgPath)) {
      const pkg = JSON.parse(readFileSync(pkgPath, "utf-8")) as { name?: string }
      if (pkg.name === ADMIN_CONSOLE_PKG) return cwd
    }
  } catch {}
  const nested = join(cwd, "packages", "admin-console")
  try {
    const pkgPath = join(nested, "package.json")
    if (existsSync(pkgPath)) {
      const pkg = JSON.parse(readFileSync(pkgPath, "utf-8")) as { name?: string }
      if (pkg.name === ADMIN_CONSOLE_PKG) return nested
    }
  } catch {}

  return join(__dirname, "..")
}

function mergePackageDotenv(): Record<string, string | undefined> {
  const mode =
    (import.meta.env as { MODE?: string } | undefined)?.MODE ??
    (process.env.NODE_ENV === "production" ? "production" : "development")
  const root = resolveAdminConsoleRoot()
  const loaded = loadPackageDotenv(mode, root)
  const out: Record<string, string | undefined> = {}
  for (const [k, v] of Object.entries(loaded)) {
    out[k] = v
  }
  return out
}

function mergePrivateEnv(): Record<string, string | undefined> {
  const base: Record<string, string | undefined> = { ...(process.env as Record<string, string | undefined>) }
  const fromVite = mergeViteImportMetaEnv()
  for (const [k, v] of Object.entries(fromVite)) {
    if (v !== undefined) base[k] = v
  }
  const fromViteLoad = mergePackageDotenv()
  for (const [k, v] of Object.entries(fromViteLoad)) {
    if (v !== undefined) base[k] = v
  }
  return base
}

export function envForIdentityProvider(): Record<string, string | undefined> {
  const mode =
    (import.meta.env as { MODE?: string } | undefined)?.MODE ??
    (process.env.NODE_ENV === "production" ? "production" : "development")
  const root = resolveAdminConsoleRoot()
  const fromFiles = mergePackageDotenv()
  let merged = normalizePrivateEnv(mergePrivateEnv())

  if (!packageDotenvDisabled() && hasAnyDotenvFileInPackage(root, mode)) {
    const assignedKeys = getAssignedKeysCached(root, mode)
    merged = normalizePrivateEnv(clearIdentityEnvVarsNotAssignedInFiles(merged, assignedKeys))
  }

  return applyIdentityProviderEnvRules(merged, fromFiles)
}

export function gatewayServiceTokensAreDistinct(tokens: {
  readonly gatewayToConsole?: string
  readonly consoleToGateway?: string
}): boolean {
  const inbound = tokens.gatewayToConsole?.trim() ?? ""
  const outbound = tokens.consoleToGateway?.trim() ?? ""
  return !inbound || !outbound || inbound !== outbound
}

export { redisUrlSatisfiesTlsRequirement }

export const PASSWORD_BREACH_LOOKUP_MODES = ["off", "hibp"] as const
export type PasswordBreachLookupMode = (typeof PASSWORD_BREACH_LOOKUP_MODES)[number]

const passwordBreachLookupSchema = z.preprocess(
  (value) => (typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined),
  z.enum(PASSWORD_BREACH_LOOKUP_MODES).default("off"),
)

export function passwordBreachLookupMode(raw: string | undefined): PasswordBreachLookupMode {
  const result = passwordBreachLookupSchema.safeParse(raw)
  if (!result.success) throw new Error("PASSWORD_BREACH_LOOKUP must be 'off' or 'hibp'")
  return result.data
}

export const ADMIN_SETUP_TOKEN_MIN_LENGTH = 32

export const adminSetupTokenSchema = z
  .string()
  .min(ADMIN_SETUP_TOKEN_MIN_LENGTH, `ADMIN_SETUP_TOKEN must be at least ${ADMIN_SETUP_TOKEN_MIN_LENGTH} characters`)
  .max(256, "ADMIN_SETUP_TOKEN must be at most 256 characters")
  .optional()

export const KEY_PROVIDERS = ["builtin", "vault", "aws-kms", "azure-kv", "onepassword", "bitwarden"] as const

export const keyProviderSchema = z.enum(KEY_PROVIDERS)

const secureCookiesSchema = z.enum(["true", "false"]).default("true")

const envSchema = gatewayUrlEnvSchema
  .safeExtend({
    DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
    REDIS_URL: z.string().min(1).default("redis://localhost:6379"),
    REDIS_TLS_CA_FILE: z.string().optional(),
    SSO_PROVIDER: z.enum(["entra", "google", "okta", "auth0", "keycloak", "oidc"]).optional(),
    SSO_CLIENT_ID: z.string().min(1).optional(),
    SSO_CLIENT_SECRET: z.string().min(1).optional(),
    SSO_TENANT_ID: z.string().optional(),
    SSO_DOMAIN: z.string().optional(),
    SSO_DISCOVERY_URL: z.string().url().optional(),
    SSO_SCOPES: z.string().optional(),
    SSO_CLAIM_USER_ID: z.string().optional(),
    SSO_CLAIM_EMAIL: z.string().optional(),
    SSO_CLAIM_GROUPS: z.string().optional(),
    SSO_ADDITIONAL_AUDIENCES: z.string().optional(),
    SSO_AGENT_CLIENT_IDS: z.string().optional(),
    ENCRYPTION_KEY: z.string().min(32, "ENCRYPTION_KEY must be at least 32 characters"),
    ADMIN_CONSOLE_URL: z.string().url("ADMIN_CONSOLE_URL must be a valid URL"),
    KEY_PROVIDER: keyProviderSchema.optional(),
    VAULT_ADDR: z.string().url().optional(),
    VAULT_TOKEN: z.string().min(1).optional(),
    VAULT_TRANSIT_KEY: z.string().min(1).optional(),
    AWS_KMS_KEY_ID: z.string().min(1).optional(),
    AWS_KMS_REGION: z.string().min(1).optional(),
    AWS_KMS_ACCESS_KEY_ID: z.string().min(1).optional(),
    AWS_KMS_SECRET_ACCESS_KEY: z.string().min(1).optional(),
    AZURE_KEYVAULT_KEY_URL: z.string().url().optional(),
    AZURE_KEYVAULT_TOKEN: z.string().min(1).optional(),
    OP_CONNECT_URL: z.string().url().optional(),
    OP_CONNECT_TOKEN: z.string().min(1).optional(),
    OP_VAULT_ID: z.string().min(1).optional(),
    BWS_API_URL: z.string().url().optional(),
    BWS_ACCESS_TOKEN: z.string().min(1).optional(),
    BWS_PROJECT_ID: z.string().min(1).optional(),
    ENCRYPTION_KEY_PREVIOUS: z.string().min(32, "ENCRYPTION_KEY_PREVIOUS must be at least 32 characters").optional(),
    DEK_CRYPTO_PERIOD_DAYS: z.coerce.number().int().positive().optional(),
    GATEWAY_TO_CONSOLE_TOKEN: z.string().min(32, "GATEWAY_TO_CONSOLE_TOKEN must be at least 32 characters").optional(),
    CONSOLE_TO_GATEWAY_TOKEN: z.string().min(32, "CONSOLE_TO_GATEWAY_TOKEN must be at least 32 characters").optional(),
    GATEWAY_DATABASE_URL: z.string().url().optional(),
    GATEWAY_DATABASE_ROLE: z.string().optional(),
    ADDITIONAL_CORS_ORIGINS: z.string().optional(),
    SECURE_COOKIES: secureCookiesSchema,
    REQUIRE_REDIS_TLS: z.enum(["true", "false"]).optional(),
    ACTIVATION_SERVER_URL: z.string().url().optional(),
    ADMIN_SETUP_TOKEN: adminSetupTokenSchema,
    PASSWORD_BREACH_LOOKUP: passwordBreachLookupSchema,
  })
  .superRefine((data, context) => {
    const environment = {
      ...process.env,
      ELLMGATE_ENV: data.ELLMGATE_ENV ?? process.env.ELLMGATE_ENV,
      NODE_ENV: data.NODE_ENV ?? process.env.NODE_ENV,
    }
    for (const key of [
      "ADMIN_CONSOLE_URL",
      "SSO_DISCOVERY_URL",
      "VAULT_ADDR",
      "AZURE_KEYVAULT_KEY_URL",
      "OP_CONNECT_URL",
      "BWS_API_URL",
      "ACTIVATION_SERVER_URL",
    ] as const) {
      const value = data[key]
      if (!value) continue
      try {
        requireHttpTransport(value, environment)
      } catch {
        context.addIssue({
          code: "custom",
          path: [key],
          message: "HTTPS is required outside explicit development mode.",
        })
      }
    }
  })
  .refine((data) => !!data.SSO_PROVIDER === !!data.SSO_CLIENT_ID, {
    message:
      "SSO is partially configured. Set both SSO_PROVIDER and SSO_CLIENT_ID, or neither (Community edition uses local admin auth).",
    path: ["SSO_PROVIDER"],
  })
  .refine(
    (data) =>
      redisUrlSatisfiesTlsRequirement({
        redisUrl: data.REDIS_URL,
        environment: {
          ...process.env,
          ELLMGATE_ENV: data.ELLMGATE_ENV ?? process.env.ELLMGATE_ENV,
          NODE_ENV: data.NODE_ENV ?? process.env.NODE_ENV,
        },
        secureCookies: data.SECURE_COOKIES,
        requireRedisTls: data.REQUIRE_REDIS_TLS,
      }),
    {
      message: "REDIS_URL must use TLS (rediss://) outside explicit development mode.",
      path: ["REDIS_URL"],
    },
  )

  .refine(
    (data) =>
      gatewayServiceTokensAreDistinct({
        gatewayToConsole: data.GATEWAY_TO_CONSOLE_TOKEN,
        consoleToGateway: data.CONSOLE_TO_GATEWAY_TOKEN,
      }),
    {
      message:
        "GATEWAY_TO_CONSOLE_TOKEN and CONSOLE_TO_GATEWAY_TOKEN must be different secrets, one per direction. " +
        "Generate each from 32 random bytes, hex encoded (64 characters).",
      path: ["CONSOLE_TO_GATEWAY_TOKEN"],
    },
  )

export type Env = z.infer<typeof envSchema>

function validated<T>(result: z.ZodSafeParseResult<T>, path: readonly string[] = []): T {
  if (result.success) return result.data
  const formatted = result.error.issues
    .map((issue) => `  - ${[...path, ...issue.path].join(".")}: ${issue.message}`)
    .join("\n")
  throw new Error(`Environment validation failed:\n${formatted}`)
}

export function env(): Env {
  return validated(envSchema.safeParse(envForIdentityProvider()))
}

export function isSecureCookies(): boolean {
  const setting = envForIdentityProvider().SECURE_COOKIES
  return validated(secureCookiesSchema.safeParse(setting), ["SECURE_COOKIES"]) === "true"
}

export function cookieSameSite(): "lax" | "strict" {
  return isSecureCookies() ? "lax" : "strict"
}
