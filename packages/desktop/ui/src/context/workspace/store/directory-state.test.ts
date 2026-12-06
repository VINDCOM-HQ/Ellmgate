import { describe, expect, test } from "bun:test"
import { createDirectoryState, createPinCounter, DEFAULT_SESSION_LIMIT, mergeProjectMeta } from "./directory-state"

describe("createDirectoryState", () => {
  test("starts loading with the cached seed values", () => {
    const state = createDirectoryState({ localMeta: { name: "x" }, iconOverride: "i", repo: { branch: "main" } })
    expect(state.status).toBe("loading")
    expect(state.localMeta).toEqual({ name: "x" })
    expect(state.iconOverride).toBe("i")
    expect(state.repo).toEqual({ branch: "main" })
    expect(state.limit).toBe(DEFAULT_SESSION_LIMIT)
    expect(state.session).toEqual([])
  })

  test("returns independent objects per call", () => {
    const seed = { localMeta: undefined, iconOverride: undefined, repo: undefined }
    expect(createDirectoryState(seed).message).not.toBe(createDirectoryState(seed).message)
  })
})

describe("mergeProjectMeta", () => {
  test("deep merges icon and commands", () => {
    const merged = mergeProjectMeta(
      { name: "a", icon: { color: "red" }, commands: { start: "go" } },
      { icon: { override: "o" } },
    )
    expect(merged).toEqual({ name: "a", icon: { color: "red", override: "o" }, commands: { start: "go" } })
  })

  test("handles a missing previous value", () => {
    expect(mergeProjectMeta(undefined, { name: "n" })).toEqual({ name: "n", icon: undefined, commands: undefined })
  })
})

describe("createPinCounter", () => {
  test("counts nested pins", () => {
    const pins = createPinCounter()
    pins.add("a")
    pins.add("a")
    expect(pins.release("a")).toBe(false)
    expect(pins.has("a")).toBe(true)
    expect(pins.release("a")).toBe(true)
    expect(pins.has("a")).toBe(false)
    expect(pins.release("missing")).toBe(true)
  })
})
