import { expect, test } from "bun:test"
import { mkdirSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { createScratchDirSync, removeScratchDirSync } from "../../../packages/platform-core/src/testing/scratch-dir"

const selector = join(import.meta.dir, "select.sh")

function git(root: string, ...args: string[]): string {
  const result = Bun.spawnSync(["git", "-c", "core.hooksPath=.git/hooks", ...args], { cwd: root })
  if (result.exitCode !== 0) throw new Error(result.stderr.toString())
  return result.stdout.toString().trim()
}

function commit(root: string, path: string): string {
  const file = join(root, path)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, "sandbox routing fixture\n")
  git(root, "add", "--", path)
  git(root, "-c", "user.name=Test Fixture", "-c", "user.email=fixture@example.test", "-c", "commit.gpgsign=false",
    "commit", "-qm", "Add routing fixture")
  return git(root, "rev-parse", "HEAD")
}

function withRepository(run: (root: string, base: string) => void): void {
  const scratch = createScratchDirSync("engine-sandbox-routing")
  try {
    git(scratch.path, "init", "-q")
    run(scratch.path, commit(scratch.path, "README.md"))
  } finally {
    removeScratchDirSync(scratch)
  }
}

function required(root: string, event: string, base = ""): boolean {
  const result = Bun.spawnSync(["bash", selector, event, base], { cwd: root })
  if (result.exitCode !== 0) throw new Error(result.stderr.toString())
  const output = result.stdout.toString().trim()
  expect(["true", "false"]).toContain(output)
  return output === "true"
}

test("unrelated engine edits run the engine job without the real sandbox proof", () => {
  withRepository((root, base) => {
    commit(root, "packages/ellmgate-engine/crates/ellmgate-engine/src/prompt/turn.rs")
    expect(required(root, "push", base)).toBe(false)
    expect(required(root, "pull_request")).toBe(false)
  })
})

test("sandbox and proxy changes run the proof across a push range", () => {
  withRepository((root, base) => {
    commit(root, "packages/sandbox-netproxy/src/main.rs")
    expect(required(root, "pull_request")).toBe(true)
    const intermediate = git(root, "rev-parse", "HEAD")
    commit(root, "docs/example.md")
    expect(required(root, "push", intermediate)).toBe(false)
    expect(required(root, "push", base)).toBe(true)
  })
})

test("a shared sandbox action or engine lockfile change runs the proof", () => {
  withRepository((root) => {
    commit(root, ".github/actions/engine-linux-sandbox/action.yml")
    expect(required(root, "pull_request")).toBe(true)
    commit(root, "packages/ellmgate-engine/Cargo.lock")
    expect(required(root, "pull_request")).toBe(true)
  })
})

test("manual runs and incomplete Git history require the real sandbox proof", () => {
  withRepository((root) => {
    expect(required(root, "workflow_dispatch")).toBe(true)
    expect(required(root, "push", "0".repeat(40))).toBe(true)
    expect(required(root, "push", "a".repeat(40))).toBe(true)
    expect(required(root, "pull_request")).toBe(true)
  })
})
