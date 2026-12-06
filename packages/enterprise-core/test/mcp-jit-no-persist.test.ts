import { test, expect, describe } from "bun:test"
import { ManagedMcpServer } from "@vindcom/platform-core/schemas/mcp-server"

const SERVER_ID = "c0000000-0000-1000-8000-000000000003"
const SECRET_VALUE = "jira-pat-DO-NOT-PERSIST"
const HEADER_VALUE = "Bearer remote-token-DO-NOT-PERSIST"

describe("ManagedMcpServer.toManaged (wire shape carries no secrets)", () => {
  const baseInfo: ManagedMcpServer.Info = {
    id: SERVER_ID,
    tenantId: "a0000000-0000-1000-8000-000000000001",
    name: "jira",
    type: "remote",
    command: ["jira-mcp"],
    args: [],
    env: { LOG_LEVEL: "debug" },
    secrets: { JIRA_TOKEN: SECRET_VALUE },
    headers: {},
    enabled: true,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }

  test("strips secrets, headers, env, command and args, keeping only wire identity", () => {
    const managed = ManagedMcpServer.toManaged(baseInfo)
    expect(managed).toEqual({
      id: SERVER_ID,
      name: "jira",
      type: "remote",
    })
    expect(JSON.stringify(managed)).not.toContain(SECRET_VALUE)
    expect("secrets" in managed).toBe(false)
    expect("headers" in managed).toBe(false)
    expect("env" in managed).toBe(false)
    expect("command" in managed).toBe(false)
    expect("args" in managed).toBe(false)
    expect("hasSecrets" in managed).toBe(false)
    expect("hasHeaders" in managed).toBe(false)
  })

  test("keeps the endpoint URL without exposing configured headers", () => {
    const remote = ManagedMcpServer.toManaged({
      ...baseInfo,
      type: "remote",
      url: "https://mcp.example/sse",
      secrets: {},
      headers: { Authorization: HEADER_VALUE },
    })
    expect(remote).toEqual({
      id: SERVER_ID,
      name: "jira",
      type: "remote",
      url: "https://mcp.example/sse",
    })
    expect(JSON.stringify(remote)).not.toContain(HEADER_VALUE)
  })

  test("SecretsResponse validates the JIT payload shape", () => {
    const ok = ManagedMcpServer.SecretsResponse.safeParse({
      secrets: { JIRA_TOKEN: SECRET_VALUE },
      headers: { Authorization: HEADER_VALUE },
    })
    expect(ok.success).toBe(true)
    const empty = ManagedMcpServer.SecretsResponse.safeParse({})
    expect(empty.success).toBe(true)
    expect(empty.success && empty.data.secrets).toEqual({})
  })
})
