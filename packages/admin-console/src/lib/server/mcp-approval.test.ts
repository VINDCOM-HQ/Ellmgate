import { describe, expect, it } from "bun:test"
import { MCP_APPROVAL_STATES, type McpApprovalState } from "@vindcom/platform-core/schemas/mcp-server"
import {
  MCP_SERVER_APPROVED_STATE,
  MCP_SERVER_ARCHIVED_STATE,
  mcpServerApprovalNeedsAttribution,
  resolveMcpServerApprovalState,
} from "./mcp-approval"

describe("MCP server approval state is derived, never supplied", () => {
  it("treats a newly configured server as approved, because presence in the console is the approval", () => {
    expect(resolveMcpServerApprovalState(undefined)).toBe("approved")
    expect(resolveMcpServerApprovalState(null)).toBe("approved")
  })

  it("lifts every non-archived state to approved, so no server can be stranded out of reach", () => {
    for (const state of MCP_APPROVAL_STATES) {
      if (state === MCP_SERVER_ARCHIVED_STATE) continue
      expect(resolveMcpServerApprovalState(state)).toBe(MCP_SERVER_APPROVED_STATE)
    }
  })

  it("leaves an archived server archived, because 0160 owns that terminal state", () => {
    expect(resolveMcpServerApprovalState(MCP_SERVER_ARCHIVED_STATE)).toBe(MCP_SERVER_ARCHIVED_STATE)
  })

  it("never resolves to a state the database CHECK would reject", () => {
    const states: readonly (McpApprovalState | null | undefined)[] = [undefined, null, ...MCP_APPROVAL_STATES]
    for (const state of states) {
      expect(MCP_APPROVAL_STATES).toContain(resolveMcpServerApprovalState(state))
    }
  })

  it("retired pending_approval, so no writer and no CHECK can reintroduce an unreachable state", () => {
    expect(MCP_APPROVAL_STATES).not.toContain("pending_approval")
  })
})

describe("approval attribution is recorded once, on the transition", () => {
  it("attributes a create and every lift out of a non-approved state", () => {
    expect(mcpServerApprovalNeedsAttribution(undefined)).toBe(true)
    expect(mcpServerApprovalNeedsAttribution(null)).toBe(true)
    expect(mcpServerApprovalNeedsAttribution("draft")).toBe(true)
    expect(mcpServerApprovalNeedsAttribution("suspended")).toBe(true)
  })

  it("does not re-stamp an already approved server, so approvedAt records the first approval", () => {
    expect(mcpServerApprovalNeedsAttribution(MCP_SERVER_APPROVED_STATE)).toBe(false)
  })

  it("does not attribute an archived server, which is never approved", () => {
    expect(mcpServerApprovalNeedsAttribution(MCP_SERVER_ARCHIVED_STATE)).toBe(false)
  })
})
