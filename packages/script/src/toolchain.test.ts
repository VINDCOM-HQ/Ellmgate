import { describe, expect, it } from "bun:test"
import { pinnedBunVersion } from "./toolchain"

describe("pinnedBunVersion", () => {
  it("reads the version from a bun packageManager pin", () => {
    expect(pinnedBunVersion("bun@1.4.3")).toBe("1.4.3")
  })

  it("ignores other managers and malformed pins", () => {
    expect(pinnedBunVersion("pnpm@9.0.0")).toBeUndefined()
    expect(pinnedBunVersion("bun")).toBeUndefined()
    expect(pinnedBunVersion(undefined)).toBeUndefined()
  })
})
