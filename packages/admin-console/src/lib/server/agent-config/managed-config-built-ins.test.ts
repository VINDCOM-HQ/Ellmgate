import { describe, expect, it } from "bun:test"
import { switchedOffBuiltIns } from "./managed-config-mapping"

describe("switchedOffBuiltIns", () => {
  it("treats a disabled built-in persona row as a switched-off built-in agent", () => {
    expect(switchedOffBuiltIns([], [{ name: "build", enabled: false }])).toEqual(["build"])
  })

  it("keeps the organisation's Built-in agents switches and drops duplicates", () => {
    expect(
      switchedOffBuiltIns(
        ["plan", "explore"],
        [
          { name: "plan", enabled: false },
          { name: "build", enabled: true },
        ],
      ),
    ).toEqual(["plan", "explore"])
  })

  it("ignores disabled custom personas and unknown names", () => {
    expect(switchedOffBuiltIns(["not-an-agent"], [{ name: "coder", enabled: false }])).toEqual([])
  })
})
