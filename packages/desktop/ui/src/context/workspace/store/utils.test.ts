import { describe, expect, test } from "bun:test"
import type { ProviderInfo, Workspace } from "@ellmgate-ai/sdk"
import { byId, byOrder, compareIds, newestFirst, stripProjectIconUrls, withoutDeprecatedModels } from "./utils"

describe("compareIds", () => {
  test("orders lexically", () => {
    expect(compareIds("a", "b")).toBe(-1)
    expect(compareIds("b", "a")).toBe(1)
    expect(compareIds("a", "a")).toBe(0)
  })

  test("byId sorts records", () => {
    expect([{ id: "c" }, { id: "a" }, { id: "b" }].sort(byId).map((x) => x.id)).toEqual(["a", "b", "c"])
  })

  test("byOrder sorts by order with the id breaking ties", () => {
    const rows = [
      { id: "b", order: 1 },
      { id: "a", order: 1 },
      { id: "z", order: 0 },
    ]
    expect([...rows].sort(byOrder).map((x) => x.id)).toEqual(["z", "a", "b"])
  })

  test("newestFirst puts the latest creation first", () => {
    const rows = [
      { id: "a", createdAt: "1970-01-01T00:00:00.001Z" },
      { id: "b", createdAt: "1970-01-01T00:00:00.003Z" },
      { id: "c", createdAt: "1970-01-01T00:00:00.002Z" },
    ]
    expect([...rows].sort(newestFirst).map((x) => x.id)).toEqual(["b", "c", "a"])
  })
})

describe("withoutDeprecatedModels", () => {
  test("drops deprecated models and keeps the rest", () => {
    const input = [
      {
        id: "p",
        defaultModelId: "fresh",
        models: [
          { id: "old", status: "deprecated" },
          { id: "fresh", status: "active" },
        ],
      },
    ] as unknown as ProviderInfo[]
    const output = withoutDeprecatedModels(input)
    expect(output[0]?.models.map((model) => model.id)).toEqual(["fresh"])
    expect(output[0]?.defaultModelId).toBe("fresh")
    expect(input[0]?.models.map((model) => model.id)).toEqual(["old", "fresh"])
  })
})

describe("stripProjectIconUrls", () => {
  test("returns the same workspace when there is nothing to strip", () => {
    const project = { id: "p", icon: { color: "blue" } } as unknown as Workspace
    expect(stripProjectIconUrls(project)).toBe(project)
  })

  test("clears url and override but keeps colour", () => {
    const project = { id: "p", icon: { url: "data:x", override: "o", color: "red" } } as unknown as Workspace
    const output = stripProjectIconUrls(project)
    expect(output.icon).toEqual({ url: undefined, override: undefined, color: "red" })
    expect(project.icon?.url).toBe("data:x")
  })
})
