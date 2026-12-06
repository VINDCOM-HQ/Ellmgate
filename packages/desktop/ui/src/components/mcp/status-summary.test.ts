import { describe, expect, test } from "bun:test"
import type { McpServerState } from "@ellmgate-ai/sdk"
import { mcpHasIssue, mcpOfferedCount, mcpQuickRows } from "./status-summary"

const byName = (...servers: McpServerState[]) =>
  Object.fromEntries(servers.map((server) => [server.serverName, server]))

const statuses = byName(
  { serverName: "zeta", status: "connected" },
  { serverName: "alpha", status: "failed", code: "mcp_server_unavailable" },
  { serverName: "jira", status: "needs_authorization" },
  { serverName: "context7", status: "disabled" },
)

describe("mcp quick status rows", () => {
  test("rows are sorted by name and carry the shared state vocabulary", () => {
    const rows = mcpQuickRows(statuses)
    expect(rows.map((row) => row.name)).toEqual(["alpha", "context7", "jira", "zeta"])
    expect(rows.map((row) => row.state)).toEqual(["unavailable", "withheld", "needs_auth", "ready"])
  })

  test("a credential or registration problem is unavailable", () => {
    const rows = mcpQuickRows(
      byName(
        { serverName: "a", status: "credential_error", code: "mcp_server_unavailable" },
        { serverName: "b", status: "needs_client_registration", code: "mcp_server_unavailable" },
      ),
    )
    expect(rows.map((row) => row.state)).toEqual(["unavailable", "unavailable"])
  })

  test("a missing status map yields no rows", () => {
    expect(mcpQuickRows(undefined)).toEqual([])
    expect(mcpQuickRows({})).toEqual([])
    expect(mcpQuickRows({ broken: undefined })).toEqual([])
  })

  test("the enabled count counts only servers offered to the model", () => {
    expect(mcpOfferedCount(mcpQuickRows(statuses))).toBe(1)
    expect(mcpOfferedCount(mcpQuickRows({}))).toBe(0)
  })

  test("the health dot flags anything that is neither offered nor deliberately withheld", () => {
    expect(mcpHasIssue(mcpQuickRows(statuses))).toBe(true)
    expect(
      mcpHasIssue(
        mcpQuickRows(byName({ serverName: "a", status: "connected" }, { serverName: "b", status: "disabled" })),
      ),
    ).toBe(false)
    expect(mcpHasIssue(mcpQuickRows(byName({ serverName: "a", status: "needs_authorization" })))).toBe(true)
    expect(mcpHasIssue(mcpQuickRows({}))).toBe(false)
  })
})
