import { describe, expect, it } from "bun:test"
import type { GatewayMessage } from "@/api/gateway-client"
import { buildBranchModel, deepestDescendant, buildChildrenMap } from "./branch-tree"

function msg(
  id: string,
  parent: string | null,
  createdMs: number,
  role: GatewayMessage["role"] = "assistant",
): GatewayMessage {
  return {
    id,
    parentId: parent,
    role,
    content: id,
    modelId: null,
    providerId: null,
    tokensPrompt: 0,
    tokensCompletion: 0,
    createdAt: new Date(createdMs).toISOString(),
  }
}

describe("buildBranchModel", () => {
  it("returns an empty path for no messages", () => {
    const m = buildBranchModel([], null)
    expect(m.pathIds).toEqual([])
    expect(m.nav.size).toBe(0)
  })

  it("walks a linear conversation root-first", () => {
    const msgs = [msg("u1", null, 1, "user"), msg("a1", "u1", 2), msg("u2", "a1", 3, "user"), msg("a2", "u2", 4)]
    const m = buildBranchModel(msgs, "a2")
    expect(m.pathIds).toEqual(["u1", "a1", "u2", "a2"])
    expect(m.nav.size).toBe(0)
  })

  it("follows the active leaf into a regenerated (assistant) sibling branch", () => {
    const msgs = [msg("u1", null, 1, "user"), msg("a1", "u1", 2), msg("a1b", "u1", 3)]
    const m = buildBranchModel(msgs, "a1b")
    expect(m.pathIds).toEqual(["u1", "a1b"])
    const nav = m.nav.get("a1b")
    expect(nav).toBeDefined()
    expect(nav!.index).toBe(1)
    expect(nav!.count).toBe(2)
    expect(nav!.siblings).toEqual(["a1", "a1b"])
  })

  it("exposes user-turn siblings created by an edit", () => {
    const msgs = [msg("u1", null, 1, "user"), msg("a1", "u1", 2), msg("u1b", null, 3, "user"), msg("a2", "u1b", 4)]
    const m = buildBranchModel(msgs, "a2")
    expect(m.pathIds).toEqual(["u1b", "a2"])
    const nav = m.nav.get("u1b")
    expect(nav!.index).toBe(1)
    expect(nav!.count).toBe(2)
  })

  it("falls back to the most-recent root branch tip when active leaf is null", () => {
    const msgs = [msg("u1", null, 1, "user"), msg("a1", "u1", 2)]
    const m = buildBranchModel(msgs, null)
    expect(m.pathIds).toEqual(["u1", "a1"])
  })

  it("ignores a dangling active-leaf id and falls back", () => {
    const msgs = [msg("u1", null, 1, "user"), msg("a1", "u1", 2)]
    const m = buildBranchModel(msgs, "does-not-exist")
    expect(m.pathIds).toEqual(["u1", "a1"])
  })

  it("does not loop forever on a cyclic parent reference", () => {
    const a = msg("a", "b", 1)
    const b = msg("b", "a", 2)
    const m = buildBranchModel([a, b], "a")
    expect(m.pathIds.length).toBeLessThanOrEqual(2)
  })
})

describe("deepestDescendant", () => {
  it("descends taking the most-recent child to a leaf", () => {
    const children = buildChildrenMap([
      msg("u1", null, 1, "user"),
      msg("a1", "u1", 2),
      msg("a1b", "u1", 3),
      msg("a1b-child", "a1b", 4),
    ])
    expect(deepestDescendant("u1", children)).toBe("a1b-child")
  })

  it("returns the node itself when it has no children", () => {
    const children = buildChildrenMap([msg("only", null, 1, "user")])
    expect(deepestDescendant("only", children)).toBe("only")
  })
})
