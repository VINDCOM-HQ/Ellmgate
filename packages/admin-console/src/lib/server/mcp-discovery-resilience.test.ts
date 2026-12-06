import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { McpAuthRequiredError, McpJsonRpcClient, McpProtocolError, McpTransportError } from "./mcp-jsonrpc-client"
import { startMockMcpServer, type MockMcpServer } from "../../../e2e/helpers/mcp-mock-server"
import { UrlValidation } from "@vindcom/platform-core/security/url-validation"
import type { McpExistingToolRow } from "./mcp-discovery-ingest"
import { runMcpDiscovery, type McpDiscoveryDependencies } from "./mcp-discovery"
import {
  TENANT,
  FOREIGN_TENANT,
  SERVER_ID,
  NOW,
  ADMIN,
  serverRow,
  makeHarness,
  wireTool,
} from "./mcp-discovery.test-support"

describe("runMcpDiscovery — drift", () => {
  test("a rug pull is recorded as drift and is not auto-approved", async () => {
    const approvedHash = "9c8ff4b5b4b3d6b6a0d9a2e1c3f4a5b6c7d8e9f0a1b2c3d4e5f60718293a4b5c"
    const existing: McpExistingToolRow[] = [
      {
        id: "row-1",
        toolName: "create_issue",
        definitionHash: approvedHash,
        descriptionHash: "b".repeat(64),
        approvedDefinitionHash: approvedHash,
        approvalState: "approved",
        removedAt: null,
      },
    ]
    const { dependencies, recorder } = makeHarness({ existing, tools: [wireTool()] })
    const outcome = await runMcpDiscovery({ tenantId: TENANT, serverId: SERVER_ID, actor: ADMIN, dependencies })

    expect(outcome.definitionDrift).toEqual(["create_issue"])
    const update = recorder.plans[0]?.updates[0]
    expect(update?.approvalState).toBe("drifted")
    expect(update?.approvedDefinitionHash).toBe(approvedHash)
    expect(update?.driftDetectedAt).toEqual(NOW)
  })
})

describe("runMcpDiscovery — failure modes preserve the last known good inventory", () => {
  test("an unreachable server records an error and touches no tool row", async () => {
    const { dependencies, recorder } = makeHarness({
      listError: new McpTransportError("Could not reach the MCP endpoint"),
    })
    const outcome = await runMcpDiscovery({ tenantId: TENANT, serverId: SERVER_ID, actor: ADMIN, dependencies })

    expect(outcome.status).toBe("error")
    expect(outcome.error?.code).toBe("unreachable")
    expect(recorder.plans).toEqual([])
    expect(recorder.discoveryWrites[0]?.discoveryStatus).toBe("error")
    expect(recorder.discoveryWrites[0]?.syncError?.length).toBeLessThanOrEqual(512)
  })

  test("a 401 becomes awaiting_credential and still records the advertised authorisation server", async () => {
    const authError = new McpAuthRequiredError("Authentication required", {
      httpStatus: 401,
      wwwAuthenticate: 'Bearer resource_metadata="https://mcp.acme.example/.well-known/oauth-protected-resource"',
      resourceMetadataUrl: "https://mcp.acme.example/.well-known/oauth-protected-resource",
    })
    const { dependencies, recorder } = makeHarness({ listError: authError })
    const outcome = await runMcpDiscovery({ tenantId: TENANT, serverId: SERVER_ID, actor: ADMIN, dependencies })

    expect(outcome.status).toBe("awaiting_credential")
    expect(outcome.error?.code).toBe("auth_required")
    expect(recorder.plans).toEqual([])
    expect(recorder.authorizationWrites[0]?.issuer).toBe("https://mcp.acme.example")
  })

  test("malformed JSON-RPC records a protocol error and never a raw upstream body", async () => {
    const { dependencies, recorder } = makeHarness({
      listError: new McpProtocolError("Invalid MCP JSON-RPC response"),
    })
    const outcome = await runMcpDiscovery({ tenantId: TENANT, serverId: SERVER_ID, actor: ADMIN, dependencies })
    expect(outcome.status).toBe("error")
    expect(outcome.error?.code).toBe("protocol_error")
    expect(recorder.discoveryWrites[0]?.syncError).not.toContain("<html>")
  })

  test("a blocked outbound target is reported as blocked_target", async () => {
    const { dependencies, recorder } = makeHarness({
      listError: new UrlValidation.BlockedOutboundTargetError("blocked_address"),
    })
    const outcome = await runMcpDiscovery({ tenantId: TENANT, serverId: SERVER_ID, actor: ADMIN, dependencies })
    expect(outcome.status).toBe("error")
    expect(outcome.error?.code).toBe("blocked_target")
    expect(recorder.plans).toEqual([])
  })

  test("a truncated tool list is reported so an admin knows the inventory is partial", async () => {
    const { dependencies } = makeHarness({ tools: [wireTool()], truncated: true })
    const outcome = await runMcpDiscovery({ tenantId: TENANT, serverId: SERVER_ID, actor: ADMIN, dependencies })
    expect(outcome.truncated).toBe(true)
  })
})

describe("runMcpDiscovery — tenant and configuration guards", () => {
  test("a foreign tenant cannot discover another tenant's server", async () => {
    const { dependencies, recorder } = makeHarness({ tools: [wireTool()] })
    const outcome = await runMcpDiscovery({
      tenantId: FOREIGN_TENANT,
      serverId: SERVER_ID,
      actor: ADMIN,
      dependencies,
    })
    expect(outcome.error?.code).toBe("not_found")
    expect(recorder.loadedServers[0]?.tenantId).toBe(FOREIGN_TENANT)
    expect(recorder.listCalls).toEqual([])
    expect(recorder.discoveryWrites).toEqual([])
  })

  test("a missing server is not found", async () => {
    const { dependencies } = makeHarness({ server: null })
    const outcome = await runMcpDiscovery({ tenantId: TENANT, serverId: SERVER_ID, actor: ADMIN, dependencies })
    expect(outcome.error?.code).toBe("not_found")
  })

  test("a server with no HTTPS endpoint is refused before any fetch", async () => {
    const { dependencies, recorder } = makeHarness({ server: serverRow({ url: "http://mcp.acme.example/mcp" }) })
    const outcome = await runMcpDiscovery({ tenantId: TENANT, serverId: SERVER_ID, actor: ADMIN, dependencies })
    expect(outcome.error?.code).toBe("not_remote")
    expect(recorder.listCalls).toEqual([])
  })

  test("a server with no usable slug is refused before any fetch, so nothing is tombstoned", async () => {
    const existing: McpExistingToolRow[] = [
      {
        id: "row-1",
        toolName: "create_issue",
        definitionHash: "a".repeat(64),
        descriptionHash: "b".repeat(64),
        approvedDefinitionHash: "a".repeat(64),
        approvalState: "approved",
        removedAt: null,
      },
    ]
    const { dependencies, recorder } = makeHarness({ server: serverRow({ slug: "" }), existing })
    const outcome = await runMcpDiscovery({ tenantId: TENANT, serverId: SERVER_ID, actor: ADMIN, dependencies })
    expect(outcome.error?.code).toBe("invalid_slug")
    expect(recorder.listCalls).toEqual([])
    expect(recorder.plans).toEqual([])
  })

  test("a server with no URL at all is refused", async () => {
    const { dependencies } = makeHarness({ server: serverRow({ url: null }) })
    const outcome = await runMcpDiscovery({ tenantId: TENANT, serverId: SERVER_ID, actor: ADMIN, dependencies })
    expect(outcome.error?.code).toBe("not_remote")
  })
})

describe("runMcpDiscovery against a live MCP server that answers over text/event-stream", () => {
  let mockServer: MockMcpServer

  beforeAll(async () => {
    mockServer = await startMockMcpServer([{ name: "resolve_library_id" }, { name: "get_library_docs" }], {
      transport: "sse",
      advisoryChallenge: true,
      protectedResourceUrl: "https://mcp.example.com/.well-known/oauth-protected-resource",
    })
  })

  afterAll(async () => {
    await mockServer.close()
  })

  function liveDependencies(base: McpDiscoveryDependencies): McpDiscoveryDependencies {
    return {
      ...base,
      listTools: async (input) =>
        new McpJsonRpcClient({
          url: mockServer.url,
          headers: input.headers,
          timeoutMs: input.timeoutMs,
          fetchImpl: (target, init) => fetch(String(target), init),
        }).listTools(),
    }
  }

  test("records the catalogue rather than a protocol error when the reply is SSE with an advisory challenge", async () => {
    const { dependencies, recorder } = makeHarness({ server: serverRow({ credentialMode: "none" }) })
    const outcome = await runMcpDiscovery({
      tenantId: TENANT,
      serverId: SERVER_ID,
      actor: ADMIN,
      dependencies: liveDependencies(dependencies),
    })

    expect(outcome.error).toBeNull()
    expect(outcome.status).toBe("synced")
    expect(outcome.added.sort()).toEqual(["get_library_docs", "resolve_library_id"])
    expect(recorder.discoveryWrites[0]?.syncError).toBeNull()
    expect(recorder.discoveryWrites[0]?.toolCount).toBe(2)
  })

  test("records the catalogue when that server splits one SSE result across two data lines", async () => {
    mockServer.setTransport("sse_split_data")
    const { dependencies } = makeHarness({ server: serverRow({ credentialMode: "none" }) })
    const outcome = await runMcpDiscovery({
      tenantId: TENANT,
      serverId: SERVER_ID,
      actor: ADMIN,
      dependencies: liveDependencies(dependencies),
    })
    mockServer.setTransport("sse")

    expect(outcome.status).toBe("synced")
    expect(outcome.added).toHaveLength(2)
  })

  test("still records awaiting_credential when that server genuinely refuses with a 401", async () => {
    mockServer.setAuthorizationMode("oauth_challenge")
    const { dependencies, recorder } = makeHarness({ server: serverRow({ credentialMode: "none" }) })
    const outcome = await runMcpDiscovery({
      tenantId: TENANT,
      serverId: SERVER_ID,
      actor: ADMIN,
      dependencies: liveDependencies(dependencies),
    })
    mockServer.setAuthorizationMode("open")

    expect(outcome.error?.code).toBe("auth_required")
    expect(outcome.status).toBe("awaiting_credential")
    expect(recorder.discoveryWrites[0]?.discoveryStatus).toBe("awaiting_credential")
  })
})
