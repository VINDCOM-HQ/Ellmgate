import { describe, expect, it } from "bun:test"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join, relative, sep } from "node:path"

const SRC_DIR = join(import.meta.dir, "..", "..")
const ROUTES_DIR = join(SRC_DIR, "routes")

const AUDIT_CALL =
  /\bauditLog\w*\(|\bauditTrailTable\b|\bauditAuthEvent\(|\brecordConsoleChange(?:Atomically)?\(|\brecordCredentialChange\(|\brecordAuditEntryChange\(|\bconsoleChangeSink\(/

const MUTATING_EXPORT =
  /export\s+(?:const|let|async\s+function|function)\s+(?:POST|PUT|PATCH|DELETE)\b|export\s*\{[^}]*\b(?:POST|PUT|PATCH|DELETE)\b[^}]*\}/

const ACTIONS_EXPORT = /export\s+const\s+actions\b/

const DELEGATED_AUDIT = /from "(?:\.\/audit|#lib\/server\/audit\.ts|\.\/http)"/

const AUDITED_MODULES: Readonly<Record<string, RegExp>> = {
  "#lib/server/session-export/audit.ts": AUDIT_CALL,
  "#lib/server/session-export/http.ts": DELEGATED_AUDIT,
  "#lib/server/session-export/service.ts": DELEGATED_AUDIT,
  "#lib/server/session-export/gateway.ts": DELEGATED_AUDIT,
  "#lib/server/observability-route.ts": AUDIT_CALL,
  "#lib/server/web-threat-feeds/admin.ts": AUDIT_CALL,
  "#lib/server/console-extension-route.ts": /\bloadOptionalConsoleExtensions\b/,
  "#lib/server/console-extension-endpoint.ts": /\bloadOptionalConsoleExtensions\b/,
  "#lib/server/mcp-observed-catalogue.ts": /\brecordAudit\(/,
  "#lib/server/evaluations-route.ts": AUDIT_CALL,
  "#lib/server/disaster-recovery/recovery-key-http.ts": AUDIT_CALL,
  "#lib/server/session-assurance-http.ts": AUDIT_CALL,
  "#lib/server/console-change-history-http.ts": AUDIT_CALL,
  "#lib/server/enterprise/loaders/evaluations.ts": /import\("@vindcom\/admin-console-enterprise\/evaluations"\)/,
  "#lib/server/enrollment/enrollment-repository.ts": AUDIT_CALL,
  "#lib/server/enrollment/activation-store.ts": AUDIT_CALL,
  "#lib/server/enrollment/revocation-service.ts": AUDIT_CALL,
  "#lib/server/enrollment/user-key-revocation.ts": AUDIT_CALL,
  "#lib/server/enrollment/user-key-admin.ts": AUDIT_CALL,
  "#lib/server/enrollment/user-key-failure-audit.ts": AUDIT_CALL,
  "#lib/server/enrollment/gateway-device-refusals.ts": AUDIT_CALL,
  "#lib/server/browser-sessions/password-sign-in.ts": AUDIT_CALL,
  "#lib/server/browser-sessions/code-sign-in.ts": AUDIT_CALL,
  "#lib/server/authorization-challenge/challenge-sign-in.ts": AUDIT_CALL,
  "#lib/server/authorization-challenge/challenge-password-change.ts": AUDIT_CALL,
  "#lib/server/mcp-tool-decisions-http.ts": AUDIT_CALL,
  "#lib/server/enrollment/attestation-deps.ts": /\bpersistMachineAttestation\b/,
  "#lib/server/enterprise/loaders/bot-host.ts": /import\("@vindcom\/bot-console"\)/,
  "#lib/server/device-audit-ingest.ts": AUDIT_CALL,
  "#lib/server/device-audit-report.ts": AUDIT_CALL,
}

const EVALUATIONS_BUILDER = "owned by the Evaluations builder"
const GATEWAY_HOT_PATH = "intentional gateway hot path: per-request service call, recorded in its own telemetry store"
const CHAT_SESSION = "assistant session route: per-conversation traffic, not admin configuration"
const READ_ONLY_POST = "read-only POST: computes a preview, lookup or connectivity test and persists nothing"

const ALLOWLIST: Readonly<Record<string, string>> = {
  "api/oidc/webui/token/+server.ts":
    "unauthenticated OIDC PKCE token proxy for the WebUI: the IdP mints the tokens, no console state changes and no principal exists to attribute",
  "api/v1/device/observability/logs/+server.ts": "intentional agent hot path: operational log ingest",
  "api/v1/device/bootstrap/+server.ts":
    "device bootstrap: provisions only the caller's own user record and is recorded in the interactive sign-in log, not admin configuration",
  "api/v1/assistant/sessions/+server.ts": CHAT_SESSION,
  "api/v1/assistant/sessions/[sessionId]/+server.ts": CHAT_SESSION,
  "api/v1/assistant/sessions/[sessionId]/messages/+server.ts": CHAT_SESSION,
  "api/v1/assistant/sessions/[sessionId]/turns/+server.ts": CHAT_SESSION,
  "api/v1/assistant/sessions/[sessionId]/turns/[turnId]/cancellation/+server.ts": CHAT_SESSION,
  "api/v1/assistant/sessions/[sessionId]/compactions/+server.ts": CHAT_SESSION,
  "api/v1/config-packs/previews/+server.ts": READ_ONLY_POST,
  "api/v1/identity-provider/connection-tests/+server.ts": READ_ONLY_POST,
  "api/v1/models/[id]/connection-check/+server.ts":
    "read-only model probe: the credential service audits credential access separately",
  "api/v1/model-pricing/resolutions/+server.ts": READ_ONLY_POST,
  "api/v1/web-search/domain-tests/+server.ts": READ_ONLY_POST,
  "internal/v1/gateway/integration-access-key-rotation-checks/+server.ts": READ_ONLY_POST,
  "internal/v1/gateway/dlp-events/+server.ts": GATEWAY_HOT_PATH,
  "internal/v1/gateway/device-refusals/heartbeats/+server.ts":
    "gateway telemetry heartbeat: folded into the compact gateway_device_heartbeat table, not admin configuration",
  "internal/v1/gateway/logs/+server.ts": GATEWAY_HOT_PATH,
  "internal/v1/gateway/request-logs/+server.ts": GATEWAY_HOT_PATH,
  "internal/v1/gateway/trace-spans/+server.ts": GATEWAY_HOT_PATH,
  "internal/v1/gateway/integration-access-keys/validations/+server.ts": GATEWAY_HOT_PATH,
  "internal/v1/gateway/integration-access-keys/[keyId]/observed-client-tools/+server.ts":
    "bounded integration tool-name observations only, with no changes to credential, configuration or policy",
  "internal/v1/gateway/integration-access-keys/[keyId]/budget-reservations/+server.ts": GATEWAY_HOT_PATH,
  "internal/v1/gateway/integration-access-keys/[keyId]/budget-settlements/+server.ts": GATEWAY_HOT_PATH,
  "internal/v1/gateway/mcp-servers/resolutions/+server.ts": GATEWAY_HOT_PATH,
  "internal/v1/gateway/skills/resolutions/+server.ts": GATEWAY_HOT_PATH,
  "internal/v1/gateway/policy-evaluations/+server.ts": GATEWAY_HOT_PATH,
  "internal/v1/gateway/subject-identity/resolutions/+server.ts": GATEWAY_HOT_PATH,
  "internal/v1/gateway/users/[userId]/agent-tools/calls/+server.ts": GATEWAY_HOT_PATH,
  "internal/v1/gateway/users/[userId]/agent-tools/task-resolutions/+server.ts": GATEWAY_HOT_PATH,
  "internal/v1/gateway/users/[userId]/quota/checks/+server.ts": GATEWAY_HOT_PATH,
  "internal/v1/gateway/users/[userId]/quota/records/+server.ts": GATEWAY_HOT_PATH,
  "internal/v1/gateway/users/[userId]/quota/reservations/+server.ts": GATEWAY_HOT_PATH,
  "internal/v1/gateway/users/[userId]/quota/settlements/+server.ts": GATEWAY_HOT_PATH,
  "internal/v1/gateway/web-access-events/+server.ts": GATEWAY_HOT_PATH,
  "internal/v1/gateway/mcp-tool-calls/+server.ts": GATEWAY_HOT_PATH,
  "internal/v1/gateway/evals/runs/[runId]/heartbeats/+server.ts": EVALUATIONS_BUILDER,
  "internal/v1/gateway/evals/runs/[runId]/results/+server.ts": EVALUATIONS_BUILDER,
}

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

function importsAuditedModule(source: string): boolean {
  return Object.keys(AUDITED_MODULES).some((specifier) => source.includes(`from "${specifier}"`))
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

describe("audit route coverage", () => {
  const routes = mutatingRoutes()

  it("discovers mutating routes", () => {
    expect(routes.length).toBeGreaterThan(50)
  })

  it("audits every mutating admin console route or allowlists it with a reason", () => {
    const missing = routes
      .filter(({ path, source }) => !AUDIT_CALL.test(source) && !importsAuditedModule(source) && !(path in ALLOWLIST))
      .map(({ path }) => path)
    expect(missing).toEqual([])
  })

  it("keeps every allowlist entry pointing at a route file that exists", () => {
    const stale = Object.keys(ALLOWLIST).filter((path) => !existsSync(join(ROUTES_DIR, path)))
    expect(stale).toEqual([])
  })

  it("gives every allowlist entry a reason", () => {
    const unexplained = Object.entries(ALLOWLIST)
      .filter(([, reason]) => reason.trim().length < 10)
      .map(([path]) => path)
    expect(unexplained).toEqual([])
  })

  it("only trusts audited modules that really write audit records", () => {
    const unaudited = Object.entries(AUDITED_MODULES)
      .filter(([specifier, evidence]) => {
        const file = modulePath(specifier)
        return !existsSync(file) || !evidence.test(readFileSync(file, "utf8"))
      })
      .map(([specifier]) => specifier)
    expect(unaudited).toEqual([])
  })
})
