import { describe, expect, test } from "bun:test"
import { lineSuffix, slashBadgeKey, splitMentionPath } from "./popover-labels"

describe("popover labels", () => {
  test("slashBadgeKey labels non-command custom sources", () => {
    expect(slashBadgeKey({ type: "builtin" })).toBeUndefined()
    expect(slashBadgeKey({ type: "custom", source: "command" })).toBeUndefined()
    expect(slashBadgeKey({ type: "custom", source: "skill" })).toBe("compose.badge.skill")
    expect(slashBadgeKey({ type: "custom", source: "mcp" })).toBe("compose.badge.mcp")
    expect(slashBadgeKey({ type: "custom", source: "plugin" })).toBe("compose.badge.plugin")
    expect(slashBadgeKey({ type: "custom" })).toBe("compose.badge.custom")
  })

  test("splitMentionPath separates folder and file, keeping directory mentions whole", () => {
    expect(splitMentionPath("src/app/main.ts")).toEqual({ folder: "src/app/", leaf: "main.ts" })
    expect(splitMentionPath("src/app/")).toEqual({ folder: "src/app/" })
  })

  test("lineSuffix formats single lines and ranges", () => {
    expect(lineSuffix(undefined)).toBe("")
    expect(lineSuffix({ startLine: 5, endLine: 5 })).toBe(":5")
    expect(lineSuffix({ startLine: 5, endLine: 9 })).toBe(":5-9")
  })
})
