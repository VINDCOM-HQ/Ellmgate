import { describe, expect, test } from "bun:test"
import { countPrefix, isOverallHealthy, rankServers, withActiveFirst } from "./summary"

describe("withActiveFirst", () => {
  test("moves or adds the active server to the front", () => {
    expect(withActiveFirst(undefined, ["a", "b"])).toEqual(["a", "b"])
    expect(withActiveFirst("b", ["a", "b"])).toEqual(["b", "a"])
    expect(withActiveFirst("c", ["a", "b"])).toEqual(["c", "a", "b"])
  })
})

describe("rankServers", () => {
  test("keeps the active server first, then healthy, unknown and unhealthy in list order", () => {
    const health = { b: { healthy: false }, c: { healthy: true }, e: { healthy: true } }
    expect(rankServers(["a", "b", "c", "d", "e"], "b", health)).toEqual(["b", "c", "e", "a", "d"])
  })
})

describe("isOverallHealthy", () => {
  test("desktop only cares about MCP", () => {
    expect(isOverallHealthy({ desktop: true, mcpIssue: false, serverHealthy: undefined })).toBe(true)
    expect(isOverallHealthy({ desktop: true, mcpIssue: true, serverHealthy: true })).toBe(false)
  })

  test("web needs a healthy server", () => {
    expect(isOverallHealthy({ desktop: false, mcpIssue: false, serverHealthy: true })).toBe(true)
    expect(isOverallHealthy({ desktop: false, mcpIssue: false, serverHealthy: undefined })).toBe(false)
  })
})

describe("small formatters", () => {
  test("countPrefix only shows positive counts", () => {
    expect(countPrefix(0)).toBe("")
    expect(countPrefix(3)).toBe("3 ")
  })
})
