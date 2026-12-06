import { describe, expect, it } from "bun:test"
import { productTagsFrom, RELEASE_MAINTAINERS, releaseInputsFrom } from "./release-context"

describe("releaseInputsFrom", () => {
  it("reads the exact version and the publish switch from ELLMGATE_ variables", () => {
    const env = { ELLMGATE_VERSION: "0.1.0-rc.1", ELLMGATE_RELEASE: "123", ELLMGATE_BUMP: "minor" }
    expect(releaseInputsFrom(env)).toEqual({ version: "0.1.0-rc.1", publish: true })
  })

  it("leaves the version unset and does not publish by default", () => {
    expect(releaseInputsFrom({})).toEqual({ version: undefined, publish: false })
  })
})

describe("productTagsFrom", () => {
  it("keeps ellmgate-v tags from git tag output", () => {
    expect(productTagsFrom("ellmgate-v0.1.0\n\n v1.2.5\nellmgate-v0.1.1-beta.1\n")).toEqual([
      "ellmgate-v0.1.0",
      "ellmgate-v0.1.1-beta.1",
    ])
  })
})

describe("RELEASE_MAINTAINERS", () => {
  it("is a frozen list of release accounts", () => {
    expect(RELEASE_MAINTAINERS).toContain("ellmgate-agent[bot]")
    expect(Object.isFrozen(RELEASE_MAINTAINERS)).toBe(true)
  })
})
