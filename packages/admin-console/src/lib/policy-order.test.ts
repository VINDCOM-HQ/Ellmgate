import { describe, expect, it } from "bun:test"
import {
  assignPriorities,
  displayOrder,
  isPriorityOrdered,
  movedTo,
  nextFreePriority,
  nextPriorityAfter,
  precedenceOrder,
  sameMembers,
} from "./policy-order"

const policy = (id: string, priority: number, type = "tool") => ({ id, name: id, type, priority })

describe("policy order", () => {
  it("orders every rule-bearing type by priority; content filters and attachments are not ordered", () => {
    for (const type of ["tool", "tool_permission", "file", "directory", "model", "custom"])
      expect(isPriorityOrdered(type)).toBe(true)
    expect(isPriorityOrdered("content_filter")).toBe(false)
    expect(isPriorityOrdered("attachment")).toBe(false)
  })

  it("lists the policy that wins first: the highest priority, which the engine applies last", () => {
    const listed = displayOrder([
      policy("low", 0),
      policy("filter", 0, "content_filter"),
      policy("high", 10),
      policy("mid", 5),
    ])
    expect(listed.map((entry) => entry.id)).toEqual(["high", "mid", "low", "filter"])
    expect(precedenceOrder([policy("filter", 9, "attachment"), policy("a", 1)]).map((entry) => entry.id)).toEqual(["a"])
  })

  it("suggests the next free priority", () => {
    expect(nextFreePriority([0, 1, 2, 5], 1)).toBe(3)
    expect(nextFreePriority([], 4)).toBe(4)
    expect(nextPriorityAfter([policy("a", 7), policy("f", 40, "content_filter")])).toBe(8)
    expect(nextPriorityAfter([])).toBe(0)
  })

  it("moves an entry up or down and ignores moves outside the list", () => {
    expect(movedTo(["a", "b", "c"], 2, 0)).toEqual(["c", "a", "b"])
    expect(movedTo(["a", "b", "c"], 0, 1)).toEqual(["b", "a", "c"])
    expect(movedTo(["a", "b"], 0, 5)).toEqual(["a", "b"])
  })

  it("reuses the existing priority numbers in the new order and reports only the policies that moved", () => {
    const current = [policy("a", 100), policy("b", 50), policy("c", 0)]
    expect(assignPriorities(current, ["a", "c", "b"])).toEqual([
      { id: "c", from: 0, to: 50 },
      { id: "b", from: 50, to: 0 },
    ])
    expect(assignPriorities(current, ["a", "b", "c"])).toEqual([])
  })

  it("accepts an order only when it names exactly the current policies", () => {
    expect(sameMembers(["a", "b"], ["b", "a"])).toBe(true)
    expect(sameMembers(["a", "b"], ["a"])).toBe(false)
    expect(sameMembers(["a", "b"], ["a", "a"])).toBe(false)
    expect(sameMembers(["a", "b"], ["a", "z"])).toBe(false)
  })
})
