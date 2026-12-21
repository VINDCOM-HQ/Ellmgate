import { beforeEach, describe, expect, test } from "bun:test"
import {
  HOME_TENANT,
  OTHER_USER_ID,
  PERSONA_ID,
  ROLE_ID,
  SERVER_A,
  USER_ID,
  homeSubject,
  resetFixtures,
  resolveMcpAccess,
  serverGrant,
  setRows,
  wireNames,
} from "./mcp-access.test-support"

const FOREIGN_TENANT = "22220000-0000-4000-8000-000000000001"
const PERSONA_NAME = "release-helper"

function availability(overrides: Record<string, unknown>): Record<string, unknown> {
  return {
    tenantId: HOME_TENANT,
    personaName: PERSONA_NAME,
    apps: null,
    userIds: null,
    roleIds: null,
    departmentIds: null,
    ...overrides,
  }
}

const personaSubject = { ...homeSubject, agentPersonaId: PERSONA_ID }

beforeEach(() => {
  resetFixtures()
  setRows("agent_persona", [{ id: PERSONA_ID, tenantId: HOME_TENANT, name: PERSONA_NAME, enabled: true }])
  setRows("persona_availability", [])
  setRows("mcp_server_grant", [
    serverGrant("s-user", { principalType: "user", principalUserId: USER_ID, mcpServerId: SERVER_A }),
    serverGrant("s-persona", {
      principalType: "agent_persona",
      principalAgentPersonaId: PERSONA_ID,
      mcpServerId: SERVER_A,
    }),
  ])
})

describe("resolveMcpAccess — persona availability gates the persona's MCP grants", () => {
  test("a persona with no audience keeps its MCP tools for every person", async () => {
    const decision = await resolveMcpAccess(personaSubject)
    expect(wireNames(decision.allowedTools)).toEqual(["srv__create_issue", "srv__delete_repo"])
  })

  test("a person inside the persona's audience gets the persona's MCP tools", async () => {
    setRows("persona_availability", [availability({ userIds: [USER_ID] })])
    const decision = await resolveMcpAccess(personaSubject)
    expect(decision.principalStatus).toBe("active")
    expect(wireNames(decision.allowedTools)).toEqual(["srv__create_issue", "srv__delete_repo"])
  })

  test("a person outside the persona's audience gets no persona-keyed MCP tool", async () => {
    setRows("persona_availability", [availability({ userIds: [OTHER_USER_ID] })])
    const decision = await resolveMcpAccess(personaSubject)
    expect(decision.allowedTools).toEqual([])
    expect(decision.servers).toEqual([])
    expect(decision.principalStatus).toBe("unknown")
    expect(decision.principals.some((entry) => entry.principalType === "agent_persona")).toBe(false)
    expect(decision.deniedTools.every((entry) => entry.reason === "unknown_principal")).toBe(true)
  })

  test("an audience role the person holds through an IdP group makes the persona available", async () => {
    setRows("role", [
      {
        id: ROLE_ID,
        idpGroupIds: ["group-alpha"],
        entraGroupIds: [],
        applicability: "explicit_groups",
        permissions: {},
      },
    ])
    setRows("persona_availability", [availability({ roleIds: [ROLE_ID] })])
    const outside = await resolveMcpAccess(personaSubject)
    expect(outside.allowedTools).toEqual([])
    const inside = await resolveMcpAccess({ ...personaSubject, idpGroups: ["group-alpha"] })
    expect(wireNames(inside.allowedTools)).toEqual(["srv__create_issue", "srv__delete_repo"])
  })

  test("a foreign tenant's availability row neither grants nor withholds the home persona", async () => {
    setRows("persona_availability", [availability({ tenantId: FOREIGN_TENANT, userIds: [OTHER_USER_ID] })])
    const unaffected = await resolveMcpAccess(personaSubject)
    expect(wireNames(unaffected.allowedTools)).toEqual(["srv__create_issue", "srv__delete_repo"])

    setRows("persona_availability", [
      availability({ userIds: [OTHER_USER_ID] }),
      availability({ tenantId: FOREIGN_TENANT, userIds: [USER_ID] }),
    ])
    const withheld = await resolveMcpAccess(personaSubject)
    expect(withheld.allowedTools).toEqual([])
  })

  test("a person's own grants without a persona are unchanged by a persona's audience", async () => {
    setRows("persona_availability", [availability({ userIds: [OTHER_USER_ID] })])
    const decision = await resolveMcpAccess(homeSubject)
    expect(wireNames(decision.allowedTools)).toEqual(["srv__create_issue", "srv__delete_repo"])
  })
})
