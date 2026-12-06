import { describe, expect, it } from "bun:test"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { createScratchDirSync, removeScratchDirSync } from "../../packages/platform-core/src/testing/scratch-dir"
import { acquireRunLock, defaultWorkRoot, privateFolderProblem, processAlive } from "./environment.ts"

describe("defaultWorkRoot", () => {
  it("uses the per-user cache folder, never the shared temp folder", () => {
    expect(defaultWorkRoot("linux", {}, "/home/dev")).toBe("/home/dev/.cache/ellmgate-ci-local")
    expect(defaultWorkRoot("darwin", { XDG_CACHE_HOME: "/x/cache" }, "/Users/dev")).toBe("/x/cache/ellmgate-ci-local")
    expect(
      defaultWorkRoot("win32", { LOCALAPPDATA: String.raw`C:\Users\dev\AppData\Local` }, String.raw`C:\Users\dev`),
    ).toBe(String.raw`C:\Users\dev\AppData\Local\ellmgate-ci-local`)
  })
})

describe("privateFolderProblem", () => {
  it("accepts a folder only its owner can use", () => {
    expect(privateFolderProblem(0o40700, 1000, 1000)).toBeNull()
  })

  it("refuses a folder another account owns or can reach", () => {
    expect(privateFolderProblem(0o40700, 0, 1000)).toContain("another account")
    expect(privateFolderProblem(0o40755, 1000, 1000)).toContain("0700")
    expect(privateFolderProblem(0o41777, 1000, 1000)).toContain("0700")
  })
})

describe("acquireRunLock", () => {
  it("lets one run hold the work folder and frees it afterwards", () => {
    const scratch = createScratchDirSync("ci-local-lock")
    const root = scratch.path
    try {
      const release = acquireRunLock(root)
      expect(readFileSync(`${root}/run.lock`, "utf8")).toBe(String(process.pid))
      expect(() => acquireRunLock(root)).toThrow("another ci:local run")
      release()
      expect(existsSync(`${root}/run.lock`)).toBe(false)
    } finally {
      removeScratchDirSync(scratch)
    }
  })

  it("takes over a lock left by a process that has exited", () => {
    const scratch = createScratchDirSync("ci-local-stale")
    const root = scratch.path
    try {
      writeFileSync(`${root}/run.lock`, "999999999")
      const release = acquireRunLock(root)
      expect(readFileSync(`${root}/run.lock`, "utf8")).toBe(String(process.pid))
      release()
    } finally {
      removeScratchDirSync(scratch)
    }
  })

  it("treats a malformed pid as no holder", () => {
    expect(processAlive(Number.NaN)).toBe(false)
    expect(processAlive(-1)).toBe(false)
    expect(processAlive(process.pid)).toBe(true)
  })
})
