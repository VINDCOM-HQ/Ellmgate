import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { mkdirSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { createScratchDirSync, removeScratchDirSync, type ScratchDir } from "@vindcom/platform-core/testing/scratch-dir"
import { CARGO_DIR_ENV, type Docker, engineBinaryPath } from "./machine-lane"
import { prepareMachineLane } from "./machine-session"

let scratch: ScratchDir | undefined

beforeEach(() => {
  scratch = createScratchDirSync("machine-lane-build")
})

afterEach(() => {
  removeScratchDirSync(scratch)
  scratch = undefined
})

function root(): string {
  if (!scratch) throw new Error("scratch folder missing")
  return scratch.path
}

function recordingDocker(cargo: string, calls: string[][]): Docker {
  return {
    run: (argv) => {
      calls.push([...argv])
      if (argv[0] === "run") {
        const binary = engineBinaryPath(cargo)
        mkdirSync(dirname(binary), { recursive: true })
        writeFileSync(binary, "")
      }
      return { ok: true, code: 0, output: "" }
    },
  }
}

describe("prepareMachineLane", () => {
  it("builds the Linux engine with the CARGO_BUILD_JOBS the run was given", () => {
    const cargo = join(root(), "cargo")
    const calls: string[][] = []
    prepareMachineLane(
      { repoRoot: root(), dir: join(root(), "stack-jobs"), logDir: join(root(), "logs") },
      { docker: recordingDocker(cargo, calls), env: { [CARGO_DIR_ENV]: cargo, CARGO_BUILD_JOBS: "3" } },
    )
    const build = calls.find((argv) => argv[0] === "run")
    expect(build).toBeDefined()
    expect(build).toContain("CARGO_BUILD_JOBS=3")
    expect(build?.join(" ")).not.toContain("CARGO_BUILD_JOBS=2")
  })

  it("builds the Linux engine with two jobs when the run sets no CARGO_BUILD_JOBS", () => {
    const cargo = join(root(), "cargo")
    const calls: string[][] = []
    prepareMachineLane(
      { repoRoot: root(), dir: join(root(), "stack-default"), logDir: join(root(), "logs") },
      { docker: recordingDocker(cargo, calls), env: { [CARGO_DIR_ENV]: cargo } },
    )
    expect(calls.find((argv) => argv[0] === "run")).toContain("CARGO_BUILD_JOBS=2")
  })
})
