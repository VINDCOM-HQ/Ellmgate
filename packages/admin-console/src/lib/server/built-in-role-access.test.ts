import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "bun:test"
import { BUILT_IN_ROLES, builtInRole, type BuiltInRoleDefinition } from "#lib/built-in-roles.ts"
import { satisfiesPermission } from "./auth"
import { CANARY_RECIPIENT_READ_PERMISSION } from "./canary-email-recipients"
import {
  OWNER_STEP_UP,
  ROUTES_ROOT,
  SIGNED_IN,
  routeInventory,
  type HandlerGate,
  type Requirement,
} from "./console-route-inventory.test-support"

type Handler = HandlerGate & { readonly file: string }

const HANDLERS: readonly Handler[] = routeInventory().flatMap((gate) =>
  gate.kind === "permission" ? gate.handlers.map((handler) => ({ ...handler, file: gate.file })) : [],
)

const READ_ONLY_LOOKUP_POSTS: readonly string[] = ["api/v1/audit-trail/fingerprints/+server.ts"]

const isWrite = (handler: Handler): boolean =>
  handler.method !== "GET" && !(handler.method === "POST" && READ_ONLY_LOOKUP_POSTS.includes(handler.file))

const SELF_APPROVALS = "api/v1/self/integration-key-approvals/+server.ts"
const APPROVAL_GATED_SELF_ISSUANCE = "api/v1/self/integration-keys/+server.ts"

const isAdministrativeWrite = (handler: Handler): boolean =>
  isWrite(handler) && !(handler.method === "POST" && handler.file === APPROVAL_GATED_SELF_ISSUANCE)

const READS_COUNTED_FOR_READERS: readonly string[] = [
  "api/v1/security-config/canary-tokens/email-recipients/+server.ts",
  "api/v1/security-config/canary-tokens/settings/+server.ts",
]

function satisfied(role: BuiltInRoleDefinition, requirement: Requirement): boolean {
  if (requirement.includes(SIGNED_IN)) return role.permissions.console_access === true
  if (requirement.includes(OWNER_STEP_UP)) return false
  return satisfiesPermission(role.permissions, requirement)
}

function reaches(role: BuiltInRoleDefinition, handler: Handler): boolean {
  return handler.requirements.every((requirement) => satisfied(role, requirement))
}

function reachable(name: string, filter: (handler: Handler) => boolean = () => true): string[] {
  const role = builtInRole(name)
  if (!role) throw new Error(`missing built-in role ${name}`)
  return HANDLERS.filter(filter)
    .filter((handler) => reaches(role, handler))
    .map((handler) => `${handler.method} ${handler.file}`)
}

function writesOutside(name: string, allowed: readonly string[]): string[] {
  const role = builtInRole(name)!
  return HANDLERS.filter(isAdministrativeWrite)
    .filter((handler) => reaches(role, handler))
    .filter((handler) => handler.requirements.every((requirement) => !requirement.some((key) => allowed.includes(key))))
    .map((handler) => `${handler.method} ${handler.file}`)
}

function writesRefusedWithin(name: string, area: string): string[] {
  const role = builtInRole(name)!
  return HANDLERS.filter(isAdministrativeWrite)
    .filter((handler) =>
      handler.requirements.every((requirement) => requirement.length === 1 && requirement[0] === area),
    )
    .filter((handler) => !reaches(role, handler))
    .map((handler) => `${handler.method} ${handler.file}`)
}

describe("built-in role reach over the route permission map", () => {
  it("covers a realistic number of console handlers", () => {
    expect(HANDLERS.filter(isWrite).length).toBeGreaterThan(100)
    expect(HANDLERS.filter((handler) => !isWrite(handler)).length).toBeGreaterThan(100)
  })

  it("lets the Global Administrator reach every handler except conversation content and owner step-up", () => {
    const refused = HANDLERS.filter((handler) => !reaches(builtInRole("Global Administrator")!, handler))
    expect(
      refused.every((handler) =>
        handler.requirements.some(
          (requirement) => requirement.includes(OWNER_STEP_UP) || requirement.includes("view_observability_content"),
        ),
      ),
    ).toBe(true)
    expect(refused.map((handler) => `${handler.method} ${handler.file}`)).toContain(
      "GET api/v1/observability/sessions/[sessionId]/messages/+server.ts",
    )
  })

  it("lets the Global Reader read without administrative write access", () => {
    expect(reachable("Global Reader", isAdministrativeWrite)).toEqual([])
    const unread = HANDLERS.filter((handler) => !isWrite(handler))
      .filter((handler) => !reaches(builtInRole("Global Reader")!, handler))
      .map((handler) => handler.file)
    expect(unread.sort()).toEqual(
      [
        "api/v1/assistant/doc-sources/+server.ts",
        "api/v1/audit-trail/fingerprint-keys/+server.ts",
        "api/v1/chargeback-exports/+server.ts",
        "api/v1/mcp-servers/[id]/tool-calls/+server.ts",
        "api/v1/observability/alerts/[id]/+server.ts",
        "api/v1/observability/sessions/[sessionId]/messages/+server.ts",
        "api/v1/security-config/canary-tokens/[id]/value/+server.ts",
        "api/v1/usage/adjustments/+server.ts",
        "api/v1/usage/adjustments/[id]/+server.ts",
        ...[
          "commands/[id]", "commands/new",
          "declarative-plugins/[id]/edit", "declarative-plugins/new",
          "departments/[id]", "departments/new",
          "elevated-execution/[id]/edit", "elevated-execution/new",
          "integration-access-keys/[id]", "integration-access-keys/new",
          "mcp-servers/[id]", "mcp-servers/[id]/access", "mcp-servers/new",
          "models/[id]", "models/new",
          "personas/[id]", "personas/new",
          "policies/[id]/edit", "policies/new",
          "releases", "roles/new",
          "sandbox-policies/[id]/edit", "sandbox-policies/new",
          "skills/[id]", "skills/new", "users/new",
          "usage/gateway-budgets/new", "usage/token-limits/new",
        ].map((route) => `${route}/+page.server.ts`),
      ].sort(),
    )
  })

  it("lets the Global Reader reach the canary recipient reads but see only how many recipients there are", () => {
    const reader = builtInRole("Global Reader")!
    const reads = HANDLERS.filter((handler) => !isWrite(handler) && READS_COUNTED_FOR_READERS.includes(handler.file))
    expect(reads.map((handler) => handler.file).sort()).toEqual([...READS_COUNTED_FOR_READERS].sort())
    expect(reads.every((handler) => reaches(reader, handler))).toBe(true)
    expect(satisfiesPermission(reader.permissions, CANARY_RECIPIENT_READ_PERMISSION)).toBe(false)
    expect(
      satisfiesPermission(builtInRole("Security Administrator")!.permissions, CANARY_RECIPIENT_READ_PERMISSION),
    ).toBe(true)
    for (const file of READS_COUNTED_FOR_READERS) {
      expect(readFileSync(join(ROUTES_ROOT, file), "utf8")).toContain("canSeeCanaryRecipients(auth)")
    }
  })

  it("lets the Audit Reader reach only the audit trail, operational logs and signed-in reads", () => {
    expect(reachable("Audit Reader", isAdministrativeWrite)).toEqual([])
    const reads = HANDLERS.filter((handler) => !isWrite(handler)).filter((handler) =>
      reaches(builtInRole("Audit Reader")!, handler),
    )
    const outside = reads.filter((handler) =>
      handler.file !== SELF_APPROVALS &&
      handler.requirements.every(
        (requirement) =>
          !requirement.includes(SIGNED_IN) &&
          !requirement.includes("view_audit_trail") &&
          !requirement.includes("view_operational_logs"),
      ),
    )
    expect(outside.map((handler) => handler.file)).toEqual([])
    expect(reads.map((handler) => handler.file)).toContain("api/v1/audit-trail/+server.ts")
    expect(reads.map((handler) => handler.file)).toContain("api/v1/observability/logs/+server.ts")
  })

  it("never lets a built-in role read conversation content", () => {
    const content = HANDLERS.filter((handler) =>
      handler.requirements.some((requirement) => requirement.includes("view_observability_content")),
    )
    expect(content.length).toBeGreaterThan(0)
    for (const role of BUILT_IN_ROLES) {
      expect(content.filter((handler) => reaches(role, handler)).map((handler) => handler.file)).toEqual([])
    }
  })

  it("allows signed-in console readers to reach approval-gated self-issuance", () => {
    for (const name of ["Global Reader", "Audit Reader"]) {
      expect(reachable(name)).toContain(`GET ${SELF_APPROVALS}`)
      expect(reachable(name)).toContain(`POST ${APPROVAL_GATED_SELF_ISSUANCE}`)
    }
  })

  it("gives User and Developer nothing in the console", () => {
    for (const name of ["User", "Developer"]) {
      expect(builtInRole(name)?.permissions.console_access).toBeUndefined()
      expect(reachable(name)).toEqual([])
    }
  })

  it.each([
    ["Security Administrator", "manage_security", ["manage_security", "manage_policies"]],
    ["User Administrator", "manage_users", ["manage_users", "manage_role_assignments", "manage_departments"]],
    ["Device Administrator", "manage_devices", ["manage_devices"]],
    ["AI Administrator", "manage_ai", ["manage_ai"]],
    ["Usage & Billing Administrator", "manage_usage", ["manage_usage", "manage_departments", "export_chargeback"]],
  ] as const)("keeps the %s to its own area", (name, area, allowed) => {
    expect(writesOutside(name, allowed)).toEqual([])
    expect(writesRefusedWithin(name, area)).toEqual([])
    expect(
      HANDLERS.filter(isWrite).filter((handler) => handler.requirements.flat().includes(area)).length,
    ).toBeGreaterThan(0)
  })

  it("gives the Knowledge Administrator no Community write, since its area is served by an Enterprise extension", () => {
    expect(writesOutside("Knowledge Administrator", ["manage_knowledge"])).toEqual([])
    expect(writesRefusedWithin("Knowledge Administrator", "manage_knowledge")).toEqual([])
  })

  it("only lets role managers write roles, and only the Global Administrator holds manage_admin_roles", () => {
    const roleWriters = BUILT_IN_ROLES.filter((role) =>
      HANDLERS.filter((handler) => isWrite(handler) && handler.file.startsWith("api/v1/roles")).some((handler) =>
        reaches(role, handler),
      ),
    ).map((role) => role.name)
    expect(roleWriters).toEqual(["Global Administrator", "User Administrator"])
    expect(BUILT_IN_ROLES.filter((role) => role.permissions.manage_admin_roles).map((role) => role.name)).toEqual([
      "Global Administrator",
    ])
  })
})
