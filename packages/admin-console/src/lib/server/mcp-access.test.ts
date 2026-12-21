import { beforeEach, describe, expect, test } from "bun:test"
import { ReservedGroups } from "@vindcom/platform-core/security/reserved-groups"
import {
  DEPARTMENT_ID,
  HASH,
  HOME_TENANT,
  KEY_ID,
  OTHER_USER_ID,
  PERSONA_ID,
  ROLE_ID,
  SERVER_A,
  SERVER_B,
  TOOL_A1,
  TOOL_A2,
  TOOL_B1,
  USER_ID,
  homeSubject,
  resolveMcpAccess,
  server,
  serverGrant,
  setRows,
  tool,
  toolGrant,
  user,
  wireNames,
  resetFixtures,
} from "./mcp-access.test-support"

beforeEach(resetFixtures)

describe("resolveMcpAccess — deny by default", () => {
  test("a new principal with no grants resolves to zero servers", async () => {
    const decision = await resolveMcpAccess(homeSubject)
    expect(decision.servers).toEqual([])
    expect(decision.allowedTools).toEqual([])
    expect(decision.deniedTools).toHaveLength(3)
    for (const denied of decision.deniedTools) {
      expect(denied.reason).toBe("no_grant")
      expect(denied.decidedByGrantId).toBeNull()
    }
  })

  test("every live tool is decided exactly once, so nothing falls through undecided", async () => {
    setRows("mcp_server_grant", [serverGrant("g1", { principalType: "user", principalUserId: USER_ID })])
    const decision = await resolveMcpAccess(homeSubject)
    const decided = [...decision.allowedTools, ...decision.deniedTools].map((entry) => entry.mcpToolId)
    expect(decided.sort()).toEqual([TOOL_A1, TOOL_A2, TOOL_B1].sort())
    expect(new Set(decided).size).toBe(3)
  })

  test("a removed tool is not policy vocabulary at all", async () => {
    setRows("mcp_tool", [
      tool(TOOL_A1, SERVER_A, "create_issue"),
      tool(TOOL_A2, SERVER_A, "delete_repo", { removedAt: new Date("2026-01-01T00:00:00.000Z") }),
    ])
    setRows("mcp_server_grant", [serverGrant("g1", { principalType: "user", principalUserId: USER_ID })])
    const decision = await resolveMcpAccess(homeSubject)
    const all = [...decision.allowedTools, ...decision.deniedTools].map((entry) => entry.mcpToolId)
    expect(all).not.toContain(TOOL_A2)
  })

  test("a server with no allowed tool is not in the allow-set", async () => {
    setRows("mcp_server_grant", [
      serverGrant("g1", { principalType: "user", principalUserId: USER_ID, mcpServerId: SERVER_A }),
    ])
    const decision = await resolveMcpAccess(homeSubject)
    expect(decision.servers.map((entry) => entry.mcpServerId)).toEqual([SERVER_A])
  })
})

describe("resolveMcpAccess — deny supremacy", () => {
  test("a tool deny beats a tool allow on the same tool", async () => {
    setRows("mcp_tool_grant", [
      toolGrant("t-allow", { principalType: "user", principalUserId: USER_ID, effect: "allow" }),
      toolGrant("t-deny", { principalType: "role", principalRoleId: ROLE_ID, effect: "deny" }),
    ])
    setRows("role", [
      { id: ROLE_ID, idpGroupIds: [], entraGroupIds: [], applicability: "tenant_default", permissions: {} },
    ])
    const decision = await resolveMcpAccess(homeSubject)
    const denied = decision.deniedTools.find((entry) => entry.mcpToolId === TOOL_A1)
    expect(denied?.reason).toBe("explicit_deny")
    expect(denied?.decidedByGrantId).toBe("t-deny")
    expect(decision.allowedTools).toEqual([])
  })

  test("a server deny beats a narrower tool allow, which is the flat union refusing an exception", async () => {
    setRows("mcp_server_grant", [
      serverGrant("s-deny", { principalType: "department", principalDepartmentId: DEPARTMENT_ID, effect: "deny" }),
    ])
    setRows("mcp_tool_grant", [
      toolGrant("t-allow", { principalType: "user", principalUserId: USER_ID, effect: "allow" }),
    ])
    setRows("user_department_membership", [
      {
        tenantId: HOME_TENANT,
        userId: USER_ID,
        departmentId: DEPARTMENT_ID,
        effectiveFrom: new Date("2020-01-01T00:00:00.000Z"),
        effectiveTo: null,
      },
    ])
    const decision = await resolveMcpAccess(homeSubject)
    expect(decision.allowedTools.map((entry) => entry.mcpToolId)).not.toContain(TOOL_A1)
    const denied = decision.deniedTools.find((entry) => entry.mcpToolId === TOOL_A1)
    expect(denied?.reason).toBe("server_denied")
    expect(denied?.decidedByGrantId).toBe("s-deny")
  })

  test("a deny still denies when its enabled flag is forged false, so the flag cannot unwind deny supremacy", async () => {
    setRows("mcp_server_grant", [
      serverGrant("s-allow", { principalType: "user", principalUserId: USER_ID, effect: "allow" }),
      serverGrant("s-deny", { principalType: "tenant_default", effect: "deny", enabled: false }),
    ])
    const decision = await resolveMcpAccess(homeSubject)
    expect(decision.allowedTools).toEqual([])
    const denied = decision.deniedTools.find((entry) => entry.mcpToolId === TOOL_A1)
    expect(denied?.reason).toBe("server_denied")
    expect(denied?.decidedByGrantId).toBe("s-deny")
  })

  test("a disabled allow grants nothing", async () => {
    setRows("mcp_server_grant", [
      serverGrant("s-allow", { principalType: "user", principalUserId: USER_ID, effect: "allow", enabled: false }),
    ])
    const decision = await resolveMcpAccess(homeSubject)
    expect(decision.allowedTools).toEqual([])
    expect(decision.deniedTools.every((entry) => entry.reason === "no_grant")).toBe(true)
  })
})

describe("resolveMcpAccess — inheritance", () => {
  test("a role allow reaches a user matched by an IdP group", async () => {
    setRows("role", [
      {
        id: ROLE_ID,
        idpGroupIds: ["group-alpha"],
        entraGroupIds: [],
        applicability: "explicit_groups",
        permissions: {},
      },
    ])
    setRows("mcp_server_grant", [
      serverGrant("s-role", { principalType: "role", principalRoleId: ROLE_ID, effect: "allow" }),
    ])

    const withoutGroup = await resolveMcpAccess(homeSubject)
    expect(withoutGroup.allowedTools).toEqual([])

    const withGroup = await resolveMcpAccess({ ...homeSubject, idpGroups: ["group-alpha"] })
    expect(wireNames(withGroup.allowedTools)).toEqual(["srv__create_issue", "srv__delete_repo"])
    expect(withGroup.allowedTools[0]?.decidedByPrincipalType).toBe("role")
  })

  test("a forwarded group named like the owner group never reaches Global Administrator grants", async () => {
    setRows("role", [
      {
        id: ROLE_ID,
        idpGroupIds: [ReservedGroups.LOCAL_ADMIN_GROUP],
        entraGroupIds: [],
        applicability: "explicit_groups",
        permissions: { console_access: true, manage_admin_roles: true },
      },
    ])
    setRows("mcp_server_grant", [
      serverGrant("s-admin", { principalType: "role", principalRoleId: ROLE_ID, effect: "allow" }),
    ])

    for (const group of [
      ReservedGroups.LOCAL_ADMIN_GROUP,
      "LOCAL_ADMIN_GROUP",
      " local_admin_group ",
      "local_\u200badmin_group",
    ]) {
      const decision = await resolveMcpAccess({ ...homeSubject, idpGroups: [group] })
      expect(decision.allowedTools).toEqual([])
    }

    setRows("user", [user({ isOwner: true })])
    const owner = await resolveMcpAccess({ ...homeSubject, idpGroups: [] })
    expect(wireNames(owner.allowedTools)).toEqual(["srv__create_issue", "srv__delete_repo"])
  })

  test("a role allow reaches a user by explicit subject assignment", async () => {
    setRows("role", [
      { id: ROLE_ID, idpGroupIds: [], entraGroupIds: [], applicability: "explicit_subjects", permissions: {} },
    ])
    setRows("role_subject_assignment", [{ roleId: ROLE_ID, subjectId: "idp:home" }])
    setRows("mcp_server_grant", [
      serverGrant("s-role", { principalType: "role", principalRoleId: ROLE_ID, effect: "allow" }),
    ])
    const decision = await resolveMcpAccess(homeSubject)
    expect(decision.allowedTools).toHaveLength(2)
  })

  test("a department allow reaches an active member and not an expired one", async () => {
    setRows("mcp_server_grant", [
      serverGrant("s-dept", { principalType: "department", principalDepartmentId: DEPARTMENT_ID, effect: "allow" }),
    ])
    setRows("user_department_membership", [
      {
        tenantId: HOME_TENANT,
        userId: USER_ID,
        departmentId: DEPARTMENT_ID,
        effectiveFrom: new Date("2020-01-01T00:00:00.000Z"),
        effectiveTo: new Date("2021-01-01T00:00:00.000Z"),
      },
    ])
    const expired = await resolveMcpAccess(homeSubject)
    expect(expired.allowedTools).toEqual([])

    setRows("user_department_membership", [
      {
        tenantId: HOME_TENANT,
        userId: USER_ID,
        departmentId: DEPARTMENT_ID,
        effectiveFrom: new Date("2020-01-01T00:00:00.000Z"),
        effectiveTo: null,
      },
    ])
    const active = await resolveMcpAccess(homeSubject)
    expect(active.allowedTools).toHaveLength(2)
    expect(active.allowedTools[0]?.decidedByPrincipalType).toBe("department")
  })

  test("a membership that has not started yet grants nothing", async () => {
    setRows("mcp_server_grant", [
      serverGrant("s-dept", { principalType: "department", principalDepartmentId: DEPARTMENT_ID, effect: "allow" }),
    ])
    setRows("user_department_membership", [
      {
        tenantId: HOME_TENANT,
        userId: USER_ID,
        departmentId: DEPARTMENT_ID,
        effectiveFrom: new Date("2999-01-01T00:00:00.000Z"),
        effectiveTo: null,
      },
    ])
    const decision = await resolveMcpAccess(homeSubject)
    expect(decision.allowedTools).toEqual([])
  })

  test("a department membership belonging to another user is not inherited", async () => {
    setRows("mcp_server_grant", [
      serverGrant("s-dept", { principalType: "department", principalDepartmentId: DEPARTMENT_ID, effect: "allow" }),
    ])
    setRows("user_department_membership", [
      {
        tenantId: HOME_TENANT,
        userId: OTHER_USER_ID,
        departmentId: DEPARTMENT_ID,
        effectiveFrom: new Date("2020-01-01T00:00:00.000Z"),
        effectiveTo: null,
      },
    ])
    const decision = await resolveMcpAccess(homeSubject)
    expect(decision.allowedTools).toEqual([])
  })

  test("a tenant_default allow reaches a principal with no other grant", async () => {
    setRows("mcp_server_grant", [serverGrant("s-default", { principalType: "tenant_default", effect: "allow" })])
    const decision = await resolveMcpAccess(homeSubject)
    expect(decision.allowedTools).toHaveLength(2)
    expect(decision.allowedTools[0]?.decidedByPrincipalType).toBe("tenant_default")
  })
})

describe("resolveMcpAccess — integration access keys", () => {
  beforeEach(() => {
    setRows("integration_access_key", [
      { id: KEY_ID, tenantId: HOME_TENANT, actingUserId: USER_ID, revoked: false, expiresAt: null, roleIds: [ROLE_ID] },
    ])
    setRows("role", [
      { id: ROLE_ID, idpGroupIds: [], entraGroupIds: [], applicability: "tenant_default", permissions: {} },
    ])
  })

  test("a key never inherits its acting human's user, role or department grants", async () => {
    setRows("mcp_server_grant", [
      serverGrant("s-user", { principalType: "user", principalUserId: USER_ID, effect: "allow" }),
      serverGrant("s-role", {
        principalType: "role",
        principalRoleId: ROLE_ID,
        effect: "allow",
        mcpServerId: SERVER_B,
      }),
    ])
    const decision = await resolveMcpAccess({
      tenantId: HOME_TENANT,
      kind: "integration_access_key",
      integrationAccessKeyId: KEY_ID,
    })
    expect(decision.allowedTools).toEqual([])
    expect(decision.principals.map((entry) => entry.principalType).sort()).toEqual([
      "integration_access_key",
      "tenant_default",
    ])
  })

  test("a key resolves its own grants", async () => {
    setRows("mcp_server_grant", [
      serverGrant("s-key", {
        principalType: "integration_access_key",
        principalIntegrationAccessKeyId: KEY_ID,
        effect: "allow",
      }),
    ])
    const decision = await resolveMcpAccess({
      tenantId: HOME_TENANT,
      kind: "integration_access_key",
      integrationAccessKeyId: KEY_ID,
    })
    expect(decision.allowedTools).toHaveLength(2)
    expect(decision.allowedTools[0]?.decidedByPrincipalType).toBe("integration_access_key")
  })

  test("a revoked or expired key resolves to nothing", async () => {
    setRows("mcp_server_grant", [
      serverGrant("s-key", {
        principalType: "integration_access_key",
        principalIntegrationAccessKeyId: KEY_ID,
        effect: "allow",
      }),
    ])
    for (const overrides of [{ revoked: true }, { expiresAt: new Date("2020-01-01T00:00:00.000Z") }]) {
      setRows("integration_access_key", [
        { id: KEY_ID, tenantId: HOME_TENANT, revoked: false, expiresAt: null, ...overrides },
      ])
      const decision = await resolveMcpAccess({
        tenantId: HOME_TENANT,
        kind: "integration_access_key",
        integrationAccessKeyId: KEY_ID,
      })
      expect(decision.principalStatus).toBe("disabled")
      expect(decision.servers).toEqual([])
      expect(decision.allowedTools).toEqual([])
    }
  })

  test("an unknown key resolves to nothing", async () => {
    setRows("integration_access_key", [])
    const decision = await resolveMcpAccess({
      tenantId: HOME_TENANT,
      kind: "integration_access_key",
      integrationAccessKeyId: KEY_ID,
    })
    expect(decision.principalStatus).toBe("unknown")
    expect(decision.allowedTools).toEqual([])
  })
})

describe("resolveMcpAccess — principal status", () => {
  test("an unknown user is denied everything", async () => {
    setRows("user", [])
    setRows("mcp_server_grant", [serverGrant("s-default", { principalType: "tenant_default", effect: "allow" })])
    const decision = await resolveMcpAccess(homeSubject)
    expect(decision.principalStatus).toBe("unknown")
    expect(decision.servers).toEqual([])
    expect(decision.deniedTools.every((entry) => entry.reason === "unknown_principal")).toBe(true)
  })

  test("a disabled user is denied everything even under a tenant-wide allow", async () => {
    setRows("user", [user({ enabled: false })])
    setRows("mcp_server_grant", [serverGrant("s-default", { principalType: "tenant_default", effect: "allow" })])
    const decision = await resolveMcpAccess(homeSubject)
    expect(decision.principalStatus).toBe("disabled")
    expect(decision.allowedTools).toEqual([])
    expect(decision.deniedTools.every((entry) => entry.reason === "principal_disabled")).toBe(true)
  })
})

describe("resolveMcpAccess — inventory gates", () => {
  beforeEach(() => {
    setRows("mcp_server_grant", [serverGrant("s-allow", { principalType: "user", principalUserId: USER_ID })])
  })

  test("an unapproved or disabled server denies its tools", async () => {
    for (const overrides of [{ approvalState: "draft" }, { approvalState: "suspended" }, { enabled: false }]) {
      setRows("mcp_server", [server(SERVER_A, overrides), server(SERVER_B)])
      const decision = await resolveMcpAccess(homeSubject)
      const denied = decision.deniedTools.find((entry) => entry.mcpToolId === TOOL_A1)
      expect(denied?.reason).toBe("server_not_approved")
      expect(decision.servers).toEqual([])
    }
  })

  test("a tool that is not approved is denied even with an explicit tool allow", async () => {
    setRows("mcp_tool", [
      tool(TOOL_A1, SERVER_A, "create_issue", { approvalState: "blocked" }),
      tool(TOOL_A2, SERVER_A, "delete_repo", { approvalState: "pending" }),
    ])
    setRows("mcp_tool_grant", [
      toolGrant("t-allow", { principalType: "user", principalUserId: USER_ID, effect: "allow" }),
    ])
    const decision = await resolveMcpAccess(homeSubject)
    expect(decision.allowedTools).toEqual([])
    expect(decision.deniedTools.map((entry) => entry.reason)).toEqual(["tool_blocked", "tool_blocked"])
  })

  test("a drifted definition is denied until it is re-approved", async () => {
    setRows("mcp_tool", [
      tool(TOOL_A1, SERVER_A, "create_issue", { definitionHash: "b".repeat(64) }),
      tool(TOOL_A2, SERVER_A, "delete_repo", { driftDetectedAt: new Date("2026-01-01T00:00:00.000Z") }),
    ])
    const decision = await resolveMcpAccess(homeSubject)
    expect(decision.allowedTools).toEqual([])
    expect(decision.deniedTools.map((entry) => entry.reason)).toEqual(["definition_drift", "definition_drift"])
  })

  test("a tool first seen after the pin is outside a server-level allow", async () => {
    setRows("mcp_tool", [
      tool(TOOL_A1, SERVER_A, "create_issue", { firstSeenCatalogueVersion: 5 }),
      tool(TOOL_A2, SERVER_A, "delete_repo", { firstSeenCatalogueVersion: 6 }),
    ])
    const decision = await resolveMcpAccess(homeSubject)
    expect(wireNames(decision.allowedTools)).toEqual(["srv__create_issue"])
    const denied = decision.deniedTools.find((entry) => entry.mcpToolId === TOOL_A2)
    expect(denied?.reason).toBe("not_in_pin")
    expect(denied?.decidedByGrantId).toBe("s-allow")
  })

  test("a tool-level allow is not bounded by the server pin, because it names the row directly", async () => {
    setRows("mcp_server_grant", [])
    setRows("mcp_tool", [tool(TOOL_A1, SERVER_A, "create_issue", { firstSeenCatalogueVersion: 99 })])
    setRows("mcp_tool_grant", [
      toolGrant("t-allow", { principalType: "user", principalUserId: USER_ID, effect: "allow" }),
    ])
    const decision = await resolveMcpAccess(homeSubject)
    expect(decision.allowedTools).toHaveLength(1)
    expect(decision.allowedTools[0]?.decidedByLevel).toBe("tool")
  })
})

describe("resolveMcpAccess — persona narrowing", () => {
  beforeEach(() => {
    setRows("agent_persona", [{ id: PERSONA_ID, tenantId: HOME_TENANT, enabled: true }])
  })

  test("a persona narrows a human's set and never widens it", async () => {
    setRows("mcp_server_grant", [
      serverGrant("s-user-a", { principalType: "user", principalUserId: USER_ID, mcpServerId: SERVER_A }),
      serverGrant("s-user-b", { principalType: "user", principalUserId: USER_ID, mcpServerId: SERVER_B }),
      serverGrant("s-persona-a", {
        principalType: "agent_persona",
        principalAgentPersonaId: PERSONA_ID,
        mcpServerId: SERVER_A,
      }),
    ])
    const withoutPersona = await resolveMcpAccess(homeSubject)
    expect(withoutPersona.servers).toHaveLength(2)

    const withPersona = await resolveMcpAccess({ ...homeSubject, agentPersonaId: PERSONA_ID })
    expect(withPersona.servers.map((entry) => entry.mcpServerId)).toEqual([SERVER_A])
    const narrowed = withPersona.deniedTools.find((entry) => entry.mcpToolId === TOOL_B1)
    expect(narrowed?.reason).toBe("persona_narrowed")
  })

  test("a persona allow cannot widen beyond the human's own set", async () => {
    setRows("mcp_server_grant", [
      serverGrant("s-persona-b", {
        principalType: "agent_persona",
        principalAgentPersonaId: PERSONA_ID,
        mcpServerId: SERVER_B,
      }),
    ])
    const decision = await resolveMcpAccess({ ...homeSubject, agentPersonaId: PERSONA_ID })
    expect(decision.allowedTools).toEqual([])
  })

  test("a persona deny denies even where the human is allowed", async () => {
    setRows("mcp_server_grant", [
      serverGrant("s-user-a", { principalType: "user", principalUserId: USER_ID, mcpServerId: SERVER_A }),
      serverGrant("s-persona-deny", {
        principalType: "agent_persona",
        principalAgentPersonaId: PERSONA_ID,
        mcpServerId: SERVER_A,
        effect: "deny",
      }),
    ])
    const decision = await resolveMcpAccess({ ...homeSubject, agentPersonaId: PERSONA_ID })
    expect(decision.allowedTools).toEqual([])
    const denied = decision.deniedTools.find((entry) => entry.mcpToolId === TOOL_A1)
    expect(denied?.reason).toBe("server_denied")
    expect(denied?.decidedByGrantId).toBe("s-persona-deny")
  })

  test("an unknown persona resolves to nothing", async () => {
    setRows("agent_persona", [])
    setRows("mcp_server_grant", [serverGrant("s-default", { principalType: "tenant_default" })])
    const decision = await resolveMcpAccess({ ...homeSubject, agentPersonaId: PERSONA_ID })
    expect(decision.principalStatus).toBe("unknown")
    expect(decision.allowedTools).toEqual([])
  })

  test("a persona resolved as its own subject uses its own grants", async () => {
    setRows("mcp_server_grant", [
      serverGrant("s-persona-a", {
        principalType: "agent_persona",
        principalAgentPersonaId: PERSONA_ID,
        mcpServerId: SERVER_A,
      }),
    ])
    const decision = await resolveMcpAccess({
      tenantId: HOME_TENANT,
      kind: "agent_persona",
      agentPersonaId: PERSONA_ID,
    })
    expect(decision.servers.map((entry) => entry.mcpServerId)).toEqual([SERVER_A])
  })
})

describe("resolveMcpAccess — decision reporting", () => {
  test("the most specific principal is reported as the decider without changing the outcome", async () => {
    setRows("role", [
      { id: ROLE_ID, idpGroupIds: [], entraGroupIds: [], applicability: "tenant_default", permissions: {} },
    ])
    setRows("mcp_server_grant", [
      serverGrant("s-default", { principalType: "tenant_default" }),
      serverGrant("s-role", { principalType: "role", principalRoleId: ROLE_ID }),
      serverGrant("s-user", { principalType: "user", principalUserId: USER_ID }),
    ])
    const decision = await resolveMcpAccess(homeSubject)
    expect(decision.allowedTools[0]?.decidedByGrantId).toBe("s-user")
    expect(decision.allowedTools[0]?.decidedByPrincipalType).toBe("user")
    expect(decision.allowedTools[0]?.decidedByLevel).toBe("server")
  })

  test("the decision carries the policy version the grants were authored under", async () => {
    const decision = await resolveMcpAccess(homeSubject)
    expect(decision.policyVersion).toBe("mcp-grant-v1")
    expect(decision.policySource).toBe("mcp_grant")
  })

  test("the allow-set carries the definition hash and severity the gateway must enforce against", async () => {
    setRows("mcp_server", [server(SERVER_A, { annotationTrust: "trusted" }), server(SERVER_B)])
    setRows("mcp_tool", [tool(TOOL_A1, SERVER_A, "create_issue", { readOnlyHint: true })])
    setRows("mcp_server_grant", [serverGrant("s-allow", { principalType: "user", principalUserId: USER_ID })])
    const decision = await resolveMcpAccess(homeSubject)
    const entry = decision.servers[0]
    expect(entry?.allowedTools).toEqual(["srv__create_issue"])
    expect(entry?.definitionHashes["srv__create_issue"]).toBe(HASH)
    expect(entry?.severities["srv__create_issue"]).toBe("read")
  })
})

describe("resolveMcpAccess — annotation trust", () => {
  async function severityFor(serverOverrides: Record<string, unknown>, toolOverrides: Record<string, unknown>) {
    setRows("mcp_server", [server(SERVER_A, serverOverrides), server(SERVER_B)])
    setRows("mcp_tool", [tool(TOOL_A1, SERVER_A, "create_issue", toolOverrides)])
    setRows("mcp_server_grant", [serverGrant("s-allow", { principalType: "user", principalUserId: USER_ID })])
    const decision = await resolveMcpAccess(homeSubject)
    return {
      allowed: decision.allowedTools[0]?.severity,
      server: decision.servers[0]?.severities["srv__create_issue"],
    }
  }

  test("an untrusted server cannot relax a tool to read by claiming readOnlyHint", async () => {
    expect(await severityFor({ annotationTrust: "untrusted" }, { readOnlyHint: true })).toEqual({
      allowed: "destructive",
      server: "destructive",
    })
  })

  test("an untrusted server cannot relax a tool by claiming destructiveHint false", async () => {
    expect(await severityFor({ annotationTrust: "untrusted" }, { destructiveHint: false })).toEqual({
      allowed: "destructive",
      server: "destructive",
    })
  })

  test("a server with no stored trust is untrusted", async () => {
    expect(await severityFor({}, { readOnlyHint: true })).toEqual({ allowed: "destructive", server: "destructive" })
    expect(await severityFor({ annotationTrust: "maybe" }, { readOnlyHint: true })).toEqual({
      allowed: "destructive",
      server: "destructive",
    })
  })

  test("an administrator override still decides on an untrusted server", async () => {
    expect(
      await severityFor({ annotationTrust: "untrusted" }, { readOnlyHint: true, severityOverride: "read" }),
    ).toEqual({ allowed: "read", server: "read" })
    expect(await severityFor({ annotationTrust: "untrusted" }, { severityOverride: "forced" })).toEqual({
      allowed: "forced",
      server: "forced",
    })
  })

  test("a trusted server keeps the hint mapping", async () => {
    expect(await severityFor({ annotationTrust: "trusted" }, { readOnlyHint: true })).toEqual({
      allowed: "read",
      server: "read",
    })
    expect(await severityFor({ annotationTrust: "trusted" }, { destructiveHint: false })).toEqual({
      allowed: "unknown",
      server: "unknown",
    })
    expect(await severityFor({ annotationTrust: "trusted" }, {})).toEqual({
      allowed: "destructive",
      server: "destructive",
    })
  })

  test("a denied tool reports the same effective severity", async () => {
    setRows("mcp_server", [server(SERVER_A, { annotationTrust: "untrusted" }), server(SERVER_B)])
    setRows("mcp_tool", [tool(TOOL_A1, SERVER_A, "create_issue", { readOnlyHint: true })])
    const decision = await resolveMcpAccess(homeSubject)
    expect(decision.deniedTools[0]?.severity).toBe("destructive")
  })
})
