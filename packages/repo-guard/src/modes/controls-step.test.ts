import { afterEach, describe, expect, it } from "bun:test"
import { createScratchDirSync, removeScratchDirSync, type ScratchDir } from "@vindcom/platform-core/testing/scratch-dir"
import { mkdirSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { parseSkip } from "../scan"
import { CONTROLS_CLI, controlsArgs, controlsStep, controlsTimeoutMs } from "./controls-step"

const roots: ScratchDir[] = []

function scratchPath(prefix: string): string {
  const dir = createScratchDirSync(prefix)
  roots.push(dir)
  return dir.path
}

function repoWithCli(): string {
  const root = scratchPath("guard-controls")
  mkdirSync(dirname(join(root, CONTROLS_CLI)), { recursive: true })
  writeFileSync(join(root, CONTROLS_CLI), "")
  return root
}

afterEach(() => {
  for (const root of roots.splice(0)) removeScratchDirSync(root)
})

describe("controlsArgs", () => {
  it("runs both lanes by default, drops the live lane on controls-live and skips on controls", () => {
    expect(controlsArgs(parseSkip(undefined))).toEqual(["pre-commit"])
    expect(controlsArgs(parseSkip("controls-live"))).toEqual(["pre-commit", "--skip-live"])
    expect(controlsArgs(parseSkip("controls"))).toBeNull()
    expect(controlsArgs(parseSkip("controls,controls-live"))).toBeNull()
  })
})

describe("controlsStep", () => {
  it("passes the hook when the conformance run passes and fails it when the run fails", () => {
    const root = repoWithCli()
    const seen: string[][] = []
    expect(controlsStep(root, parseSkip(undefined), (_root, args) => (seen.push([...args]), 0))).toBe(true)
    expect(controlsStep(root, parseSkip(undefined), () => 1)).toBe(false)
    expect(seen).toEqual([["pre-commit"]])
  })

  it("does not run when skipped or when the conformance package is absent", () => {
    const calls: string[] = []
    const runner = () => (calls.push("ran"), 1)
    expect(controlsStep(repoWithCli(), parseSkip("controls"), runner)).toBe(true)
    const empty = scratchPath("guard-controls-empty")
    expect(controlsStep(empty, parseSkip(undefined), runner)).toBe(true)
    expect(calls).toEqual([])
  })
})

describe("controlsTimeoutMs", () => {
  it("defaults to thirty minutes and accepts a positive whole number of minutes", () => {
    expect(controlsTimeoutMs(undefined)).toBe(30 * 60_000)
    expect(controlsTimeoutMs("5")).toBe(5 * 60_000)
    expect(controlsTimeoutMs("0")).toBe(30 * 60_000)
    expect(controlsTimeoutMs("soon")).toBe(30 * 60_000)
  })
})
