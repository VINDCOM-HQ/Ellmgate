import { describe, expect, it } from "bun:test"
import { duplicateTargets, restorableResources, restoreTarget } from "./console-change-restore-targets"

describe("console change restore targets", () => {
  it("registers every restore target once", () => {
    expect(restorableResources().length).toBeGreaterThan(30)
    expect(duplicateTargets()).toEqual([])
  })

  it("declares every restore target completely", () => {
    const incomplete = restorableResources().filter((resource) => {
      const target = restoreTarget(resource)
      return !target || target.fields.length === 0 || target.fields.some((field) => target.secretFields.includes(field))
    })
    expect(incomplete).toEqual([])
  })

  it("answers no target for a resource with no restore", () => {
    expect(restoreTarget("user_password")).toBeNull()
    expect(restoreTarget("memory-policy")?.resource).toBe("memory-policy")
  })
})
