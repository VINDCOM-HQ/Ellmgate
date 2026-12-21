import { describe, expect, test } from "bun:test"
import { readdirSync, readFileSync, statSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import {
  matchRolesForGroups,
  resolveRoleApplicability,
  roleIsIneligibleForTenantDefault,
  roleIsReviewedAccess,
} from "./role-matching"
import { validateRoleApplicability } from "./role-applicability-validation"

const here = dirname(fileURLToPath(import.meta.url))
const srcRoot = join(here, "../..")

const ADMIN = { manage_admin_roles: true }
const VIEWER = { use_agent: true }
const REVIEWED_ACCESS = {
  view_operational_logs: true,
  view_observability_dashboards: true,
  view_all_usage: true,
  export_chargeback: true,
}

const APPROVED_OPS_VIEWER_SUBJECT = "e0d34cf7-0000-4000-8000-000000000001"
const ORDINARY_SUBJECT = "00000000-0000-4000-8000-0000000000aa"

function role(overrides: Record<string, unknown>) {
  return {
    id: "role-1",
    idpGroupIds: [],
    entraGroupIds: [],
    applicability: "explicit_groups",
    permissions: VIEWER,
    assignedSubjectIds: [],
    ...overrides,
  }
}

function matches(input: Record<string, unknown>, groups: string[], subjectId: string | null) {
  return matchRolesForGroups([role(input)], groups, subjectId).length === 1
}

describe("empty groups never grant", () => {
  test("an explicit_groups role with no mappings matches nobody", () => {
    expect(matches({ applicability: "explicit_groups", idpGroupIds: [] }, ["admin"], ORDINARY_SUBJECT)).toBe(false)
    expect(matches({ applicability: "explicit_groups", entraGroupIds: [] }, [], ORDINARY_SUBJECT)).toBe(false)
  })

  test("a zero-mapping reviewed-access role never resolves for any subject", () => {
    const zeroMappingOpsViewer = {
      applicability: "explicit_groups",
      idpGroupIds: [],
      entraGroupIds: [],
      permissions: REVIEWED_ACCESS,
    }
    expect(matches(zeroMappingOpsViewer, ["ops"], APPROVED_OPS_VIEWER_SUBJECT)).toBe(false)
    expect(matches(zeroMappingOpsViewer, [], ORDINARY_SUBJECT)).toBe(false)
    expect(validateRoleApplicability(zeroMappingOpsViewer).ok).toBe(false)
  })
})

describe("blank and revoked subjects never grant", () => {
  const subjectRole = { applicability: "explicit_subjects", assignedSubjectIds: [APPROVED_OPS_VIEWER_SUBJECT] }

  test("the approved explicit subject resolves", () => {
    expect(matches(subjectRole, [], APPROVED_OPS_VIEWER_SUBJECT)).toBe(true)
  })

  test("an ordinary tenant user does not resolve", () => {
    expect(matches(subjectRole, [], ORDINARY_SUBJECT)).toBe(false)
  })

  test("a blank, whitespace or missing subject never resolves", () => {
    for (const candidate of ["", "   ", null]) {
      expect(matches(subjectRole, [], candidate)).toBe(false)
    }
  })

  test("a revoked assignment leaves no assigned subject and never resolves", () => {
    expect(matches({ ...subjectRole, assignedSubjectIds: [] }, [], APPROVED_OPS_VIEWER_SUBJECT)).toBe(false)
  })

  test("group membership never substitutes for an explicit subject assignment", () => {
    expect(matches({ ...subjectRole, idpGroupIds: ["ops"] }, ["ops"], ORDINARY_SUBJECT)).toBe(false)
  })
})

describe("tenant_default eligibility", () => {
  test("a privileged role can never be tenant_default", () => {
    expect(resolveRoleApplicability(role({ applicability: "tenant_default", permissions: ADMIN }))).toBe("invalid")
    expect(matches({ applicability: "tenant_default", permissions: ADMIN }, [], ORDINARY_SUBJECT)).toBe(false)
    expect(validateRoleApplicability({ applicability: "tenant_default", permissions: ADMIN }).ok).toBe(false)
  })

  test("a reviewed-access role can never be tenant_default", () => {
    expect(roleIsReviewedAccess({ permissions: REVIEWED_ACCESS })).toBe(true)
    expect(roleIsIneligibleForTenantDefault({ permissions: REVIEWED_ACCESS })).toBe(true)
    expect(resolveRoleApplicability(role({ applicability: "tenant_default", permissions: REVIEWED_ACCESS }))).toBe(
      "invalid",
    )
    expect(matches({ applicability: "tenant_default", permissions: REVIEWED_ACCESS }, [], ORDINARY_SUBJECT)).toBe(false)
    const validation = validateRoleApplicability({ applicability: "tenant_default", permissions: REVIEWED_ACCESS })
    expect(validation.ok).toBe(false)
    expect(validation.ok === false && validation.reasonCode).toBe("reviewed_access_tenant_default_forbidden")
  })

  test("each reviewed-access permission independently blocks tenant_default", () => {
    for (const permission of [
      "view_operational_logs",
      "view_observability_dashboards",
      "view_all_usage",
      "export_chargeback",
    ]) {
      const permissions = { [permission]: true }
      expect(validateRoleApplicability({ applicability: "tenant_default", permissions }).ok).toBe(false)
      expect(matches({ applicability: "tenant_default", permissions }, [], ORDINARY_SUBJECT)).toBe(false)
    }
  })

  test("the Global Administrator role can never be tenant_default", () => {
    const seededAdmin = {
      applicability: "tenant_default",
      permissions: {},
      isSystem: true,
      name: "Global Administrator",
    }
    const validation = validateRoleApplicability(seededAdmin)
    expect(validation.ok).toBe(false)
    expect(validation.ok === false && validation.reasonCode).toBe("seeded_admin_tenant_default_forbidden")
  })

  test("ordinary product access remains tenant_default eligible", () => {
    expect(resolveRoleApplicability(role({ applicability: "tenant_default", permissions: VIEWER }))).toBe(
      "tenant_default",
    )
    expect(matches({ applicability: "tenant_default", permissions: VIEWER }, [], ORDINARY_SUBJECT)).toBe(true)
  })
})

describe("client-controlled fields never grant", () => {
  test("an unknown or client-shaped applicability fails closed", () => {
    for (const applicability of ["everyone", "TENANT_DEFAULT", "", "explicit", "admin"]) {
      expect(resolveRoleApplicability(role({ applicability }))).toBe("invalid")
      expect(matches({ applicability }, ["admin"], ORDINARY_SUBJECT)).toBe(false)
    }
  })

  test("a subject that merely looks like the approved one does not resolve", () => {
    const subjectRole = { applicability: "explicit_subjects", assignedSubjectIds: [APPROVED_OPS_VIEWER_SUBJECT] }
    for (const forged of [
      `${APPROVED_OPS_VIEWER_SUBJECT} `,
      `${APPROVED_OPS_VIEWER_SUBJECT}x`,
      APPROVED_OPS_VIEWER_SUBJECT.toUpperCase(),
      "e0d34cf7",
    ]) {
      expect(matches(subjectRole, [], forged)).toBe(false)
    }
  })
})

function walkSourceFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === ".svelte-kit") continue
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) {
      walkSourceFiles(full, acc)
    } else if (full.endsWith(".ts") && !full.endsWith(".test.ts")) {
      acc.push(full)
    }
  }
  return acc
}

describe("every product consumer uses the corrected role model", () => {
  test("no production source calls matchRolesForGroups outside the shared subject resolver", () => {
    const offenders = walkSourceFiles(srcRoot)
      .filter((file) => !file.endsWith("subject-role-resolution.ts") && !file.endsWith("role-matching.ts"))
      .filter((file) => readFileSync(file, "utf8").includes("matchRolesForGroups"))
      .map((file) => file.slice(srcRoot.length + 1).replaceAll("\\", "/"))

    expect(offenders).toEqual([])
  })

  test("the shared resolver loads active assignments before matching", () => {
    const resolver = readFileSync(join(srcRoot, "lib/server/subject-role-resolution.ts"), "utf8")
    expect(resolver).toContain("loadActiveSubjectAssignments")
    expect(resolver).toContain("attachAssignedSubjects")
    expect(resolver).toContain("input.subjectId")
  })

  test("named role consumers resolve through the shared subject resolver", () => {
    const consumers = [
      "lib/server/auth.ts",
      "lib/server/gateway-roles.ts",
      "lib/server/department-auth.ts",
      "lib/server/assistant-persona.ts",
      "lib/server/chat-provider-logic.ts",
      "routes/api/v1/device/bootstrap/+server.ts",
      "lib/server/agent-config/config-caller.ts",
      "lib/server/agent-config/audience-caller.ts",
      "routes/api/v1/device/heartbeats/+server.ts",
    ]
    for (const consumer of consumers) {
      const source = readFileSync(join(srcRoot, consumer), "utf8")
      expect(source).toContain("subject-role-resolution")
    }
  })

  test("authenticated role consumers match by the context's role subject, never the raw token subject", () => {
    const consumers = [
      "lib/server/auth.ts",
      "lib/server/department-auth.ts",
      "lib/server/assistant-persona.ts",
      "lib/server/session-export/access.ts",
      "routes/api/v1/device/bootstrap/+server.ts",
      "lib/server/agent-config/config-caller.ts",
      "lib/server/agent-config/audience-caller.ts",
      "routes/api/v1/device/heartbeats/+server.ts",
    ]
    for (const consumer of consumers) {
      const source = readFileSync(join(srcRoot, consumer), "utf8")
      expect(source).toContain("roleSubjectOf(")
      expect(source).not.toContain("subjectId: auth.userId")
    }
  })

  test("internal gateway routes pass a server-derived principal, never a client role claim", () => {
    const routes = [
      "routes/internal/v1/gateway/users/[userId]/models/+server.ts",
      "routes/internal/v1/gateway/users/[userId]/quota/checks/+server.ts",
      "routes/internal/v1/gateway/users/[userId]/agent-tools/calls/+server.ts",
      "routes/internal/v1/gateway/users/[userId]/agent-tools/task-resolutions/+server.ts",
      "routes/internal/v1/gateway/policy-evaluations/+server.ts",
    ]
    for (const route of routes) {
      const source = readFileSync(join(srcRoot, route), "utf8")
      expect(source).toContain("requireGatewayService")
      expect(source).toContain("resolveEffectiveRoleIds(tenantId, groups, actingRoleIds, principalId)")
      expect(source).not.toContain('request.headers.get("x-user-role')
      expect(source).not.toContain('request.headers.get("x-is-admin")')
    }
  })

  test("every gateway consumer parses a principal, never a raw subject", () => {
    const routes = [
      "routes/internal/v1/gateway/users/[userId]/models/+server.ts",
      "routes/internal/v1/gateway/users/[userId]/quota/checks/+server.ts",
      "routes/internal/v1/gateway/users/[userId]/agent-tools/calls/+server.ts",
      "routes/internal/v1/gateway/users/[userId]/agent-tools/task-resolutions/+server.ts",
      "routes/internal/v1/gateway/users/[userId]/chat-providers/+server.ts",
      "routes/internal/v1/gateway/policy-evaluations/+server.ts",
    ]
    for (const route of routes) {
      const source = readFileSync(join(srcRoot, route), "utf8")
      expect(source).toContain("parsePrincipalHeader")
      expect(source).not.toContain("parseSubjectHeader")
    }
  })

  test("the gateway's principal meets the stored IdP subject in exactly one resolver", () => {
    const offenders = walkSourceFiles(srcRoot)
      .filter((file) => !file.endsWith("principal-subject.ts"))
      .filter((file) => /resolve(IdpSubjectForPrincipal|CallerPrincipal)\(/.test(readFileSync(file, "utf8")))
      .map((file) => file.slice(srcRoot.length + 1).replaceAll("\\", "/"))
      .filter((file) => !file.endsWith("import"))

    expect(offenders.sort()).toEqual([
      "lib/server/auth.ts",
      "lib/server/exchanged-bearer.ts",
      "lib/server/gateway-roles.ts",
      "lib/server/oidc-token-response.ts",
      "routes/internal/v1/gateway/users/[userId]/chat-providers/+server.ts",
    ])
  })

  test("the principal resolver never disjoins the primary key with the IdP-subject columns", () => {
    const resolver = readFileSync(join(srcRoot, "lib/server/principal-subject.ts"), "utf8")

    expect(resolver).toContain("eq(userTable.id, principal)")
    expect(resolver).toContain("isUuidString")
    expect(resolver).not.toContain("or(")
    expect(resolver).not.toContain("idpUserId, principal")
    expect(resolver).not.toContain("entraObjectId")
  })

  test("acting role ids are re-resolved against live tenant roles rather than trusted verbatim", () => {
    const source = readFileSync(join(srcRoot, "lib/server/gateway-roles.ts"), "utf8")
    expect(source).toContain("resolveLiveTenantRoleIds")
    expect(source).not.toContain("return [...actingRoleIds]")
  })
})

describe("agent heartbeat stays an authentication boundary", () => {
  const heartbeatPath = "routes/api/v1/device/heartbeats/+server.ts"

  test("heartbeat resolves roles only to select usage limits, never to grant authority", () => {
    const source = readFileSync(join(srcRoot, heartbeatPath), "utf8")

    expect(source).toContain("subject-role-resolution")
    expect(source).toContain("matchRolesForTenantSubject")

    const roleUses = source.split("\n").filter((line) => line.includes("matchedRoleIds"))
    expect(roleUses.length).toBeGreaterThan(0)
    for (const line of roleUses) {
      const declaresResolution = line.includes("const matchedRoleIds")
      const selectsUsageLimit = line.includes("l.roleId") && line.includes('l.target === "role"')
      const buildsLimitSubject = line.includes("buildLimitSubject(")
      expect(declaresResolution || selectsUsageLimit || buildsLimitSubject).toBe(true)
    }
  })

  test("heartbeat resolves roles by IdP subject, never by database user id", () => {
    const source = readFileSync(join(srcRoot, heartbeatPath), "utf8")

    expect(source).toContain("roleSubjectOf(auth)")
    expect(source).not.toContain("subjectId: userId")
    expect(source).not.toContain("subjectId: dbUserId")
  })

  test("heartbeat grants no permission, admin, department, persona or provider authority", () => {
    const source = readFileSync(join(srcRoot, heartbeatPath), "utf8")

    for (const forbidden of [
      "requireRole(",
      "requirePermission(",
      "requireAnyPermission(",
      "enforcePersonaPermission(",
      "resolveAllowedDepartmentIds(",
      "permissions[",
      "isAdmin",
    ]) {
      expect(source).not.toContain(forbidden)
    }
  })
})
