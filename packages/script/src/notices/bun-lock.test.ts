import { describe, expect, it } from "bun:test"
import { keySegments, parseBunLock, resolveFrom, runtimeDependencies, workspaceDependencies } from "./bun-lock"
import { lockedClosure } from "./js"

const LOCK = `{
  "lockfileVersion": 1,
  "workspaces": {
    "": { "name": "root", "dependencies": { "app": "workspace:*" }, },
    "packages/app": {
      "name": "app",
      "dependencies": { "lib": "workspace:*", "left": "1.0.0", "@scope/kit": "2.0.0", },
      "devDependencies": { "tool": "1.0.0", "bundled": "1.0.0", },
    },
    "packages/lib": { "name": "lib", "dependencies": { "shared": "2.0.0" } },
    "vendor/secret": { "name": "secret", "dependencies": { "hidden": "1.0.0" } },
  },
  "packages": {
    "app": ["app@workspace:packages/app"],
    "lib": ["lib@workspace:packages/lib"],
    "secret": ["secret@workspace:vendor/secret"],
    "left": ["left@1.0.0", "", { "dependencies": { "shared": "^1.0.0" }, "peerDependencies": { "peer": "*", "maybe": "*" }, "optionalPeers": ["maybe"] }, "sha512-a"],
    "shared": ["shared@2.0.0", "", {}, "sha512-b"],
    "left/shared": ["shared@1.0.0", "", {}, "sha512-c"],
    "peer": ["peer@1.0.0", "", {}, "sha512-d"],
    "maybe": ["maybe@1.0.0", "", {}, "sha512-e"],
    "@scope/kit": ["@scope/kit@2.0.0", "", { "dependencies": { "secret": "workspace:*", "deep": "1.0.0" } }, "sha512-f"],
    "deep": ["deep@1.0.0", "", {}, "sha512-g"],
    "hidden": ["hidden@1.0.0", "", {}, "sha512-h"],
    "tool": ["tool@1.0.0", "", {}, "sha512-i"],
    "bundled": ["bundled@1.0.0", "", {}, "sha512-j"],
  },
}`

const lock = parseBunLock(LOCK)
const names = (found: { name: string; version: string }[]) => found.map((pkg) => `${pkg.name}@${pkg.version}`).sort()

describe("bun.lock parsing", () => {
  it("accepts the trailing commas bun writes", () => {
    expect(Object.keys(lock.workspaces)).toContain("packages/app")
  })

  it("keeps scoped names together when splitting nested keys", () => {
    expect(keySegments("@a/b/c/@d/e")).toEqual(["@a/b", "c", "@d/e"])
  })

  it("prefers a nested key and falls back to the hoisted one", () => {
    expect(resolveFrom(lock, "left", "shared")?.version).toBe("1.0.0")
    expect(resolveFrom(lock, "lib", "shared")?.version).toBe("2.0.0")
    expect(resolveFrom(lock, "left", "absent")).toBeUndefined()
  })

  it("follows dependencies and required peers but not optional peers", () => {
    const left = resolveFrom(lock, "", "left")
    expect(left === undefined ? [] : runtimeDependencies(left.meta)).toEqual(["shared", "peer"])
  })

  it("adds only the bundled dev dependencies a workspace declares", () => {
    expect(workspaceDependencies(lock, "packages/app", { dependencies: false, bundledDev: ["bundled"] })).toEqual([
      "bundled",
    ])
    expect(() => workspaceDependencies(lock, "packages/app", { dependencies: true, bundledDev: ["nope"] })).toThrow(
      "nope",
    )
  })
})

describe("lockedClosure", () => {
  const skipVendor = (workspace: string) => workspace.startsWith("vendor/")

  it("walks workspaces and third-party packages and skips excluded workspaces", () => {
    const start = { workspace: "packages/app", names: ["lib", "left", "@scope/kit"] }
    expect(names(lockedClosure(lock, start, skipVendor))).toEqual([
      "@scope/kit@2.0.0",
      "deep@1.0.0",
      "left@1.0.0",
      "peer@1.0.0",
      "shared@1.0.0",
      "shared@2.0.0",
    ])
  })

  it("does not follow the dependencies of shallow packages", () => {
    const start = { workspace: "packages/app", names: ["@scope/kit"], shallow: ["@scope/kit"] }
    expect(names(lockedClosure(lock, start, skipVendor))).toEqual(["@scope/kit@2.0.0"])
  })

  it("fails loudly when the lockfile cannot resolve a dependency", () => {
    expect(() => lockedClosure(lock, { workspace: "packages/app", names: ["ghost"] }, skipVendor)).toThrow("ghost")
  })
})
