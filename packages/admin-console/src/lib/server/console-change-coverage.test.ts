import { describe, expect, it } from "bun:test"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join, relative, sep } from "node:path"

const SRC_DIR = join(import.meta.dir, "..", "..")
const ROUTES_DIR = join(SRC_DIR, "routes")

const CHANGE_CALL =
  /\brecordConsoleChange(?:Atomically)?\(|\brecordAuditEntryChange\(|\brecordCredentialChange\(|\bconsoleChangeSink\(/

const VALUE_HELPERS = /\bauditDiff\(|\bauditSnapshot\(/

const MUTATING_EXPORT =
  /export\s+(?:const|let|async\s+function|function)\s+(?:POST|PUT|PATCH|DELETE)\b|export\s*\{[^}]*\b(?:POST|PUT|PATCH|DELETE)\b[^}]*\}/

const ACTIONS_EXPORT = /export\s+const\s+actions\b/

const CHANGE_MODULES: readonly string[] = [
  "#lib/server/observability-route.ts",
  "#lib/server/evaluations-route.ts",
  "#lib/server/console-extension-route.ts",
  "#lib/server/console-extension-endpoint.ts",
  "#lib/server/enterprise/loaders/bot-host.ts",
  "#lib/server/web-threat-feeds/admin.ts",
  "#lib/server/session-export/audit.ts",
  "#lib/server/session-export/http.ts",
  "#lib/server/session-export/service.ts",
  "#lib/server/disaster-recovery/recovery-key-http.ts",
  "#lib/server/session-assurance-http.ts",
  "#lib/server/mcp-tool-decisions-http.ts",
  "#lib/server/enrollment/revocation-service.ts",
  "#lib/server/enrollment/user-key-revocation.ts",
  "#lib/server/enrollment/user-key-admin.ts",
  "#lib/server/console-change-history-http.ts",
  "#lib/server/enterprise/hosts/console-change-restore-host.ts",
]

const SERVICE_WRITER_EVIDENCE = /\bConsoleChangeFields\.changeDetail\(/

const MODULE_EVIDENCE: Readonly<Record<string, RegExp>> = {
  "#lib/server/console-extension-route.ts": /\bloadOptionalConsoleExtensions\b/,
  "#lib/server/console-extension-endpoint.ts": /\bloadOptionalConsoleExtensions\b/,
  "#lib/server/enterprise/loaders/bot-host.ts": /import\("@vindcom\/bot-console"\)/,
  "#lib/server/enrollment/revocation-service.ts": SERVICE_WRITER_EVIDENCE,
  "#lib/server/enrollment/user-key-revocation.ts": SERVICE_WRITER_EVIDENCE,
  "#lib/server/enrollment/user-key-admin.ts": SERVICE_WRITER_EVIDENCE,
  "#lib/server/session-export/http.ts": /from "\.\/audit"/,
  "#lib/server/session-export/service.ts": /from "\.\/audit"/,
  "#lib/server/console-change-history-http.ts": /\bcreateConsoleChangeRestoreHost\(/,
}

const ENTERPRISE_HOSTS_DIR = join(SRC_DIR, "lib", "server", "enterprise", "hosts")

const HOST_AUDIT_HOOK = /\bauditLog\s*:/

const BOT_CONSOLE_AUDIT = join(SRC_DIR, "..", "..", "..", "ee", "bots", "bot-console", "src", "audit.ts")

const SIGN_IN = "sign-in, token or browser session traffic: recorded as auth events, not a console setting"
const CHAT_SESSION = "assistant session route: per-conversation traffic, not a console setting"
const READ_ONLY_POST = "read-only POST: computes a preview, lookup or connectivity test and changes no setting"

const NOT_A_SETTING: Readonly<Record<string, string>> = {
  "api/oidc/authorize-challenge/+server.ts": SIGN_IN,
  "api/oidc/revoke/+server.ts": SIGN_IN,
  "api/oidc/token/+server.ts": SIGN_IN,
  "api/oidc/webui/token/+server.ts": SIGN_IN,
  "api/v1/browser-sessions/+server.ts": SIGN_IN,
  "api/v1/browser-sessions/current/+server.ts": SIGN_IN,
  "api/v1/browser-sessions/current/refreshes/+server.ts": SIGN_IN,
  "api/v1/setup/+server.ts":
    "first-run setup: creates the deployment owner with the one-time setup code before any console user exists",
  "api/v1/assistant/sessions/+server.ts": CHAT_SESSION,
  "api/v1/assistant/sessions/[sessionId]/+server.ts": CHAT_SESSION,
  "api/v1/assistant/sessions/[sessionId]/messages/+server.ts": CHAT_SESSION,
  "api/v1/assistant/sessions/[sessionId]/turns/+server.ts": CHAT_SESSION,
  "api/v1/assistant/sessions/[sessionId]/turns/[turnId]/cancellation/+server.ts": CHAT_SESSION,
  "api/v1/assistant/sessions/[sessionId]/compactions/+server.ts": CHAT_SESSION,
  "api/v1/config-packs/previews/+server.ts": READ_ONLY_POST,
  "api/v1/identity-provider/connection-tests/+server.ts": READ_ONLY_POST,
  "api/v1/models/[id]/connection-check/+server.ts": READ_ONLY_POST,
  "api/v1/model-pricing/resolutions/+server.ts": READ_ONLY_POST,
  "api/v1/web-search/domain-tests/+server.ts": READ_ONLY_POST,
  "api/v1/audit-trail/fingerprints/+server.ts": READ_ONLY_POST,
  "api/v1/admin/rls-bypass/+server.ts":
    "owner RLS break-glass arm and disarm: a session safeguard recorded by its dedicated signed writer, auditLogRlsBypass",
  "api/v1/audit-trail/verifications/+server.ts":
    "audit chain verification: reads the trail and records its own verify row, changes no setting",
}

const NOT_A_SETTING_PREFIXES: Readonly<Record<string, string>> = {
  "api/v1/device/":
    "device and agent traffic, authenticated by the device credential: event ingest and the device's own state",
  "internal/v1/gateway/":
    "gateway service traffic, authenticated by the gateway service token: recorded by its own audit writers",
}

const PENDING_WIRING: Readonly<Record<string, string>> = {}

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name)
    return entry.isDirectory() ? walk(full) : [full]
  })
}

function toRoutePath(file: string): string {
  return relative(ROUTES_DIR, file).split(sep).join("/")
}

function modulePath(specifier: string): string {
  return join(SRC_DIR, "lib", specifier.replace(/^#lib\//, ""))
}

function isMutatingRoute(file: string, source: string): boolean {
  if (file.endsWith(`${sep}+server.ts`)) return MUTATING_EXPORT.test(source)
  if (file.endsWith(`${sep}+page.server.ts`)) return ACTIONS_EXPORT.test(source)
  return false
}

function mutatingRoutes(): Array<{ path: string; source: string }> {
  return walk(ROUTES_DIR)
    .map((file) => ({ file, source: readFileSync(file, "utf8") }))
    .filter(({ file, source }) => isMutatingRoute(file, source))
    .map(({ file, source }) => ({ path: toRoutePath(file), source }))
}

function usesChangeModule(source: string): boolean {
  return CHANGE_MODULES.some((specifier) => source.includes(`from "${specifier}"`))
}

function goesThroughHelper(source: string): boolean {
  return CHANGE_CALL.test(source) || usesChangeModule(source)
}

const PLAIN_AUDIT_CALL = /\bauditLog\(/g
const CALL_END = /\)\s*(?:\n|$)/
const READ_AUDIT_WINDOW = 600

function auditCallText(source: string, start: number): string {
  const window = source.slice(start, start + READ_AUDIT_WINDOW)
  const end = window.search(CALL_END)
  return end === -1 ? window : window.slice(0, end)
}

function plainAuditCalls(source: string): number {
  return [...source.matchAll(PLAIN_AUDIT_CALL)].filter(
    (match) => !/forceLog:\s*true/.test(auditCallText(source, match.index)),
  ).length
}

function enterpriseHostSources(): Array<{ name: string; source: string }> {
  return readdirSync(ENTERPRISE_HOSTS_DIR, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts"))
    .map((entry) => ({ name: entry.name, source: readFileSync(join(ENTERPRISE_HOSTS_DIR, entry.name), "utf8") }))
}

function isNotASetting(path: string): boolean {
  return path in NOT_A_SETTING || Object.keys(NOT_A_SETTING_PREFIXES).some((prefix) => path.startsWith(prefix))
}

function moduleEvidence(specifier: string): RegExp {
  return MODULE_EVIDENCE[specifier] ?? CHANGE_CALL
}

describe("console change coverage", () => {
  const routes = mutatingRoutes()

  it("discovers mutating routes", () => {
    expect(routes.length).toBeGreaterThan(150)
  })

  it("records every mutating console route through the change helper or names why it is not a setting change", () => {
    const missing = routes
      .filter(({ path, source }) => !goesThroughHelper(source) && !isNotASetting(path) && !(path in PENDING_WIRING))
      .map(({ path }) => path)
    expect(missing).toEqual([])
  })

  it("records no mutation with a plain auditLog call once the route goes through the helper", () => {
    const mixed = routes
      .filter(({ path, source }) => !isNotASetting(path) && !(path in PENDING_WIRING) && plainAuditCalls(source) > 0)
      .map(({ path }) => path)
    expect(mixed).toEqual([])
  })

  it("keeps before and after values out of route audit rows", () => {
    const leaking = routes.filter(({ source }) => VALUE_HELPERS.test(source)).map(({ path }) => path)
    expect(leaking).toEqual([])
  })

  it("only trusts change modules that really go through the change helper", () => {
    const unproven = CHANGE_MODULES.filter((specifier) => {
      const file = modulePath(specifier)
      return !existsSync(file) || !moduleEvidence(specifier).test(readFileSync(file, "utf8"))
    })
    expect(unproven).toEqual([])
  })

  it("routes every Enterprise host audit hook through the change helper", () => {
    const hooks = enterpriseHostSources().filter(({ source }) => HOST_AUDIT_HOOK.test(source))
    expect(hooks.length).toBeGreaterThan(0)
    expect(hooks.filter(({ source }) => !CHANGE_CALL.test(source)).map(({ name }) => name)).toEqual([])
  })

  it.skipIf(!existsSync(BOT_CONSOLE_AUDIT))("records changed field names from the Enterprise bot console", () => {
    expect(/out\.change\s*=/.test(readFileSync(BOT_CONSOLE_AUDIT, "utf8"))).toBe(true)
  })

  it("keeps every allowlist entry pointing at a mutating route that exists", () => {
    const known = new Set(routes.map(({ path }) => path))
    const stale = Object.keys(NOT_A_SETTING).filter((path) => !known.has(path))
    expect(stale).toEqual([])
  })

  it("gives every allowlist entry a reason", () => {
    const reasons = [...Object.values(NOT_A_SETTING), ...Object.values(NOT_A_SETTING_PREFIXES)]
    expect(reasons.filter((reason) => reason.trim().length < 20)).toEqual([])
  })

  it("drops a pending route from the list once it goes through the helper", () => {
    const sources = new Map(routes.map(({ path, source }) => [path, source]))
    const wired = Object.keys(PENDING_WIRING).filter((path) => {
      const source = sources.get(path)
      return source === undefined || goesThroughHelper(source)
    })
    expect(wired).toEqual([])
  })
})
