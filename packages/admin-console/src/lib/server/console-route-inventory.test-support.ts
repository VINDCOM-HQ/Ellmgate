import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative } from "node:path"
import { fileURLToPath } from "node:url"
import * as AccessPermissions from "#lib/access-permissions.ts"
import { GATEWAY_OPS_USAGE_PERMISSIONS } from "#lib/server/gateway-ops-request-log-aggregate.ts"
import { SESSION_ACTIVITY_PERMISSIONS } from "#lib/server/observability-access.ts"
import { OBSERVABILITY_VIEW_PERMISSIONS } from "#lib/server/observability-route.ts"

export const PACKAGE_ROOT = fileURLToPath(new URL("../../..", import.meta.url))
export const ROUTES_ROOT = join(PACKAGE_ROOT, "src", "routes")

export type Requirement = readonly string[]

export const SIGNED_IN = "any signed-in caller"
export const OWNER_STEP_UP = "the console owner, with password step-up"

export type HandlerGate = {
  readonly method: string
  readonly requirements: readonly Requirement[]
}

export type RouteGate =
  | { readonly file: string; readonly kind: "permission"; readonly handlers: readonly HandlerGate[] }
  | { readonly file: string; readonly kind: "exempt"; readonly category: string }
  | { readonly file: string; readonly kind: "unmapped" }

const CONSTANTS: Readonly<Record<string, readonly string[]>> = {
  USAGE_VIEW_PERMISSIONS: AccessPermissions.USAGE_VIEW_PERMISSIONS,
  USER_DIRECTORY_PERMISSIONS: AccessPermissions.USER_DIRECTORY_PERMISSIONS,
  ROLE_DIRECTORY_PERMISSIONS: AccessPermissions.ROLE_DIRECTORY_PERMISSIONS,
  ROLE_WRITE_PERMISSIONS: AccessPermissions.ROLE_WRITE_PERMISSIONS,
  FLEET_VIEW_PERMISSIONS: AccessPermissions.FLEET_VIEW_PERMISSIONS,
  AUDIT_TRAIL_VIEW_PERMISSIONS: AccessPermissions.AUDIT_TRAIL_VIEW_PERMISSIONS,
  AUDIT_DESTINATION_VIEW_PERMISSIONS: AccessPermissions.AUDIT_DESTINATION_VIEW_PERMISSIONS,
  POLICY_VIEW_PERMISSIONS: AccessPermissions.POLICY_VIEW_PERMISSIONS,
  GATEWAY_BUDGET_READ_PERMISSIONS: AccessPermissions.GATEWAY_BUDGET_READ_PERMISSIONS,
  RESERVATION_HEALTH_PERMISSIONS: AccessPermissions.RESERVATION_HEALTH_PERMISSIONS,
  GATEWAY_OPS_USAGE_PERMISSIONS,
  SESSION_ACTIVITY_PERMISSIONS,
  OBSERVABILITY_VIEW_PERMISSIONS,
}

const reader = (area: AccessPermissions.ConfigurationArea) => AccessPermissions.configurationReaders(area)
const byMethod = (area: AccessPermissions.ConfigurationArea) => (method: string) =>
  [AccessPermissions.areaRequirement(area, method)].flat()

export type Delegate = {
  readonly call: RegExp
  readonly module: string
  readonly requirement: (method: string) => Requirement
}

export const DELEGATES: readonly Delegate[] = [
  { call: /\bevaluationsRoute\(/, module: "src/lib/server/evaluations-route.ts", requirement: byMethod("ai") },
  {
    call: /\bbotHostAdminConsole\(/,
    module: "src/lib/server/enterprise/loaders/bot-host.ts",
    requirement: byMethod("ai"),
  },
  {
    call: /\brequireThreatFeedAdmin\(/,
    module: "src/lib/server/web-threat-feeds/admin.ts",
    requirement: byMethod("security"),
  },
  {
    call: /\badminMutation\(/,
    module: "src/lib/server/enrollment/admin-route.ts",
    requirement: () => ["manage_devices"],
  },
  { call: /\bdecideMcpTools\(/, module: "src/lib/server/mcp-tool-decisions-http.ts", requirement: () => ["manage_ai"] },
  {
    call: /\brequireHistoryAccess\(/,
    module: "src/lib/server/console-change-history-http.ts",
    requirement: () => ["view_audit_trail"],
  },
  {
    call: /\brestoreVersion\(/,
    module: "src/lib/server/enterprise/hosts/console-change-restore-host.ts",
    requirement: () => [...AccessPermissions.CONSOLE_CHANGE_RESTORE_PERMISSIONS],
  },
  {
    call: /\b(setSessionAssurancePin|confirmSessionAssuranceDowngrade)\(/,
    module: "src/lib/server/session-assurance-http.ts",
    requirement: () => ["manage_platform"],
  },
  {
    call: /\brecoveryKeyStatus\(/,
    module: "src/lib/server/disaster-recovery/recovery-key-http.ts",
    requirement: () => reader("platform"),
  },
  {
    call: /\b(generateRecoveryKey|rotateRecoveryKeyRoute)\(/,
    module: "src/lib/server/disaster-recovery/recovery-key-http.ts",
    requirement: () => [OWNER_STEP_UP],
  },
]

export type ExemptAudience = "client" | "operator"

export const EXEMPT_PREFIXES: readonly {
  readonly prefix: string
  readonly category: string
  readonly audience: ExemptAudience
}[] = [
  { prefix: "internal/", category: "gateway service credential", audience: "client" },
  { prefix: "api/v1/device/", category: "enrolled device credential", audience: "client" },
  { prefix: "api/oidc/", category: "public OIDC issuer and the pre-auth app sign-in challenge", audience: "client" },
  { prefix: ".well-known/", category: "public OIDC issuer", audience: "client" },
  { prefix: "health/", category: "public health check", audience: "client" },
  { prefix: "ready/", category: "public readiness check", audience: "client" },
  { prefix: "login/", category: "console sign-in flow", audience: "client" },
  { prefix: "setup/", category: "first-run setup", audience: "client" },
  { prefix: "api/v1/setup/", category: "first-run setup", audience: "client" },
  { prefix: "api/v1/browser-sessions/", category: "console sign-in flow", audience: "client" },
  { prefix: "api/v1/sign-in-settings/", category: "public sign-in settings", audience: "client" },
  { prefix: "api/v1/me/", category: "self-service for the signed-in person", audience: "client" },
  { prefix: "account/", category: "self-service for the signed-in person", audience: "client" },
  { prefix: "api/v1/user-memory", category: "self-service for the signed-in person", audience: "client" },
  { prefix: "api/v1/getting-started/", category: "signed-in; tasks filtered per permission", audience: "operator" },
  { prefix: "getting-started/", category: "signed-in; tasks filtered per permission", audience: "operator" },
  { prefix: "api/v1/updates/", category: "signed-in; dismisses a banner for the person", audience: "operator" },
  {
    prefix: "api/v1/assistant/",
    category: "console assistant; each tool checks its own permission",
    audience: "client",
  },
  { prefix: "api/v1/session-export", category: "session exports; owner, grant or manage_platform", audience: "client" },
  {
    prefix: "[...enterprisePath]/",
    category: "Enterprise extension pages; Enterprise licence, then the extension's own checks",
    audience: "client",
  },
  {
    prefix: "api/v1/[...enterpriseApi]/",
    category: "Enterprise extension APIs; the extension checks its own permission",
    audience: "client",
  },
  {
    prefix: "observability/sealed-content/",
    category: "page shell; its API requires view_observability_content",
    audience: "operator",
  },
]

export const CLIENT_ROUTE_ADMIN_HANDLERS: Readonly<Record<string, string>> = {
  "api/v1/assistant/doc-sources/+server.ts GET": "documentation sources are console configuration",
  "api/v1/assistant/doc-sources/+server.ts POST": "documentation sources are console configuration",
  "api/v1/assistant/doc-sources/[sourceId]/+server.ts DELETE": "documentation sources are console configuration",
  "api/v1/session-export-policy/+server.ts PATCH": "changing the session export policy is a console action",
}

export function clientAudience(file: string): boolean {
  return EXEMPT_PREFIXES.some((entry) => entry.audience === "client" && file.startsWith(entry.prefix))
}

export const EXEMPT_FILES: Readonly<Record<string, string>> = {
  "+layout.server.ts": "root layout; computes page access from the permission map",
  "+page.server.ts": "dashboard; signed-in",
  "api/v1/admin/rls-bypass/+server.ts": "owner-only break-glass, checked in the handler",
  "api/v1/config-lists/+server.ts": "signed-in read of instruction lists used by agents",
  "api/v1/market-intelligence/+server.ts": "signed-in read of public market data",
  "api/v1/market-intelligence/benchmarks/+server.ts": "signed-in read of public market data",
  "api/v1/market-intelligence/endpoints/+server.ts": "signed-in read of public market data",
  "api/v1/market-intelligence/endpoints/[slug]/+server.ts": "signed-in read of public market data",
  "api/v1/market-intelligence/models/+server.ts": "signed-in read of public market data",
  "api/v1/market-intelligence/provider-comparisons/+server.ts": "signed-in read of public market data",
  "api/v1/model-catalog/+server.ts": "signed-in read of the public model catalogue",
  "api/v1/usage/agents/[id]/+server.ts": "scoped to the caller's own agent or usage permissions",
  "api/v1/web-search/categories/+server.ts": "signed-in read of the web category list",
  "personas/+page.server.ts": "page shell; persona APIs are gated",
  "pricing/+page.server.ts": "page shell; pricing APIs are gated",
  "identity-provider/+page.server.ts": "page shell; shows the saved flag only to platform readers",
}

const GATE_CALL =
  /require(?:Role|RoleForAction|Permission|AnyPermission)\(\s*[\w.]+\s*,\s*([^)]*?)\)|requireEnterprisePage\(\s*\w+\s*,\s*"[^"]+"\s*,\s*(\[[^\]]*\]|[A-Z_]+)/g

const HANDLER = /^export (?:const|async function) (GET|POST|PUT|PATCH|DELETE|load|actions)\b/m

function parseRequirement(raw: string): Requirement | null {
  const text = raw.trim().replace(/,$/, "").trim()
  const literal = /^"([a-z_]+)"$/.exec(text)
  if (literal) return [literal[1] ?? ""]
  const constant = /^\[?\s*(?:\.\.\.)?([A-Z_]+)\s*\]?$/.exec(text)
  if (constant) return CONSTANTS[constant[1] ?? ""] ?? null
  if (text.startsWith("[")) {
    const items = [...text.matchAll(/"([a-z_]+)"|\.\.\.([A-Z_]+)/g)].flatMap((match) =>
      match[1] ? [match[1]] : [...(CONSTANTS[match[2] ?? ""] ?? [])],
    )
    return items.length > 0 ? items : null
  }
  return null
}

function requirementsIn(segment: string, method: string): Requirement[] {
  const direct = [...segment.matchAll(GATE_CALL)].map((match) => parseRequirement(match[1] ?? match[2] ?? ""))
  if (direct.some((requirement) => requirement === null)) throw new Error(`unparsed gate: ${segment.slice(0, 120)}`)
  const delegated = DELEGATES.filter((delegate) => delegate.call.test(segment)).map((delegate) =>
    delegate.requirement(method),
  )
  const gated = [...(direct as Requirement[]), ...delegated]
  if (gated.length === 0 && /\brequireAuth\(/.test(segment)) return [[SIGNED_IN]]
  return gated
}

function segments(text: string): { method: string; body: string }[] {
  const parts = text.split(/(?=^export (?:const|async function) (?:GET|POST|PUT|PATCH|DELETE|load|actions)\b)/m)
  return parts.flatMap((part) => {
    const method = HANDLER.exec(part)?.[1]
    return method ? [{ method: method === "load" ? "GET" : method === "actions" ? "POST" : method, body: part }] : []
  })
}

function exemption(file: string): string | null {
  const explicit = EXEMPT_FILES[file]
  if (explicit) return explicit
  return EXEMPT_PREFIXES.find((entry) => file.startsWith(entry.prefix))?.category ?? null
}

export function classifyRoute(file: string, text: string): RouteGate {
  const handlers = segments(text).map((segment) => ({
    method: segment.method,
    requirements: requirementsIn(segment.body, segment.method),
  }))
  const signedInOnly = handlers.every((handler) =>
    handler.requirements.every((requirement) => requirement.length === 1 && requirement[0] === SIGNED_IN),
  )
  const category = exemption(file)
  if (handlers.length > 0 && !signedInOnly && handlers.every((handler) => handler.requirements.length > 0)) {
    return { file, kind: "permission", handlers }
  }
  if (category) return { file, kind: "exempt", category }
  return { file, kind: "unmapped" }
}

function routeFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return routeFiles(path)
    return /^\+(?:server|page\.server|layout\.server)\.ts$/.test(name) ? [path] : []
  })
}

export function routeInventory(): readonly RouteGate[] {
  return routeFiles(ROUTES_ROOT)
    .map((path) => relative(ROUTES_ROOT, path).replaceAll("\\", "/"))
    .sort()
    .map((file) => classifyRoute(file, readFileSync(join(ROUTES_ROOT, file), "utf8")))
}

export function requirementLabel(requirement: Requirement): string {
  return requirement.map((permission) => (/^[a-z_]+$/.test(permission) ? `\`${permission}\`` : permission)).join(" or ")
}

export function mappingTableRows(inventory: readonly RouteGate[]): string[] {
  return inventory.flatMap((gate) => {
    if (gate.kind !== "permission") return []
    return gate.handlers.map(
      (handler) =>
        `| \`${gate.file.replace(/\/?\+(?:server|page\.server|layout\.server)\.ts$/, "") || "/"}\` | ${handler.method} | ${handler.requirements.map(requirementLabel).join("; then ")} |`,
    )
  })
}

export function exemptTableRows(inventory: readonly RouteGate[]): string[] {
  return inventory.flatMap((gate) =>
    gate.kind === "exempt"
      ? [
          `| \`${gate.file.replace(/\/?\+(?:server|page\.server|layout\.server)\.ts$/, "") || "/"}\` | ${gate.category} |`,
        ]
      : [],
  )
}
