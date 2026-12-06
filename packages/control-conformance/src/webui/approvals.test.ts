import { describe, expect, it } from "bun:test"
import { ControlCase } from "../case/schema"
import { approvalTracker, frameReader } from "./approvals"

const requested = (id: string, sessionApproval: boolean) => ({
  event: "turn.approval.requested",
  data: JSON.stringify({
    id,
    toolName: "lookup_find",
    serverName: "lookup",
    argumentsSummary: "{}",
    sessionApproval,
    expiresAt: "2026-11-30T12:00:00Z",
  }),
})

describe("reading the WebUI turn stream as it arrives", () => {
  it("yields each frame once its blank line arrives, across chunk boundaries", () => {
    const reader = frameReader()
    expect(reader.push("id: 1\nevent: turn.approval.req")).toEqual([])
    expect(reader.push('uested\ndata: {"id":"a"}\n')).toEqual([])
    expect(reader.push("\nevent: turn.finished\r\ndata: {}\r\n\r\n")).toEqual([
      { event: "turn.approval.requested", data: '{"id":"a"}' },
      { event: "turn.finished", data: "{}" },
    ])
    expect(reader.flush()).toEqual([])
  })

  it("flushes a last frame that ends without a blank line", () => {
    const reader = frameReader()
    expect(reader.push("event: turn.finished\ndata: {}")).toEqual([])
    expect(reader.flush()).toEqual([{ event: "turn.finished", data: "{}" }])
  })
})

describe("answering the gateway's tool approvals", () => {
  it("answers each approval with the next reply and counts the offers", async () => {
    const sent: [string, string][] = []
    const tracker = approvalTracker(["always", "deny"], async (id, decision) => {
      sent.push([id, decision])
      return null
    })
    await tracker.see(requested("a", true))
    await tracker.see(requested("b", false))
    expect(sent).toEqual([
      ["a", "allow_always"],
      ["b", "deny"],
    ])
    expect(tracker.facts().approvals).toBe(2)
    expect(tracker.facts().approvalOffers).toEqual([
      { sessionApproval: true, alwaysPatterns: [] },
      { sessionApproval: false, alwaysPatterns: [] },
    ])
    expect(tracker.facts().approvalRefusals).toEqual([])
  })

  it("leaves an approval unanswered when the replies run out, so the gateway's timeout decides", async () => {
    const sent: string[] = []
    const tracker = approvalTracker([], async (id) => {
      sent.push(id)
      return null
    })
    await tracker.see(requested("a", true))
    expect(sent).toEqual([])
    expect(tracker.facts().approvals).toBe(1)
  })

  it("records the gateway's refusal of a reply", async () => {
    const tracker = approvalTracker(["always"], async () => "allow_always_not_permitted")
    await tracker.see(requested("a", false))
    expect(tracker.facts().approvalRefusals).toEqual(["allow_always_not_permitted"])
  })

  it("reads gateway tool outcomes from the tool finished frames", async () => {
    const tracker = approvalTracker([], async () => null)
    await tracker.see({ event: "turn.tool.finished", data: '{"id":"c1","toolName":"lookup_find","status":"done"}' })
    await tracker.see({ event: "turn.tool.finished", data: '{"id":"c2","toolName":"lookup_list","status":"error"}' })
    await tracker.see({ event: "turn.tool.finished", data: "not json" })
    expect(tracker.facts().tools).toEqual([
      { name: "lookup_find", succeeded: true, failure: null },
      { name: "lookup_list", succeeded: false, failure: "error" },
    ])
  })
})

describe("the WebUI turn options of a case", () => {
  const base = {
    id: "community.mcp.webui-approval-shape",
    title: "WebUI approval replies",
    control: "MCP servers: persona permission rules",
    proves: ["gateway.mcp.persona-permission-asks"],
    enforcedBy: "gateway",
    covers: ["packages/gateway/src/tool_approval.rs"],
    request: { webuiTurn: { approvalReplies: ["once"] }, messages: [{ role: "user", content: "hi" }] },
    cells: { "*": { status: [200] } },
  }

  it("is accepted on the WebUI surface alone", () => {
    expect(ControlCase.Schema.safeParse({ ...base, surfaces: ["webui"] }).success).toBe(true)
  })

  it("is refused on any other surface", () => {
    const parsed = ControlCase.Schema.safeParse({ ...base, surfaces: ["webui", "integration"] })
    expect(parsed.success).toBe(false)
    expect(JSON.stringify(parsed.error?.issues ?? [])).toContain("only the WebUI surface answers gateway tool approvals")
  })
})
