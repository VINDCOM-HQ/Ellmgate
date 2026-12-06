import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { existsSync } from "node:fs"
import { writeFile } from "node:fs/promises"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { createScratchDir, removeScratchDir, type ScratchDir } from "@vindcom/platform-core/testing/scratch-dir"

const guardModule = pathToFileURL(join(import.meta.dir, "test-isolation-guard.ts")).href
const scratchModule = pathToFileURL(Bun.resolveSync("@vindcom/platform-core/testing/scratch-dir", import.meta.dir)).href

const SUBPROCESS_TEST_TIMEOUT_MS = 60_000
const WORKSPACE_HOOK_TIMEOUT_MS = 30_000
const REMOVE_ATTEMPTS = 20
const REMOVE_BACKOFF_MS = 100
const TRANSIENT_REMOVE_CODES = new Set(["EBUSY", "EPERM", "ENOTEMPTY"])

let workspaceScratch: ScratchDir | undefined
let workspace = ""

function errorCode(error: unknown): string | undefined {
  if (!(error instanceof Error) || !("code" in error)) return undefined
  return typeof error.code === "string" ? error.code : undefined
}

async function removeWorkspace(dir: ScratchDir): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await removeScratchDir(dir)
      return
    } catch (error) {
      const code = errorCode(error)
      if (code === undefined || !TRANSIENT_REMOVE_CODES.has(code) || attempt >= REMOVE_ATTEMPTS) throw error
      await Bun.sleep(REMOVE_BACKOFF_MS * attempt)
    }
  }
}

async function runBunTest(
  args: readonly string[],
  files: readonly string[] = ["./first.test.ts", "./second.test.ts"],
): Promise<{ exitCode: number; output: string }> {
  const child = Bun.spawn([process.execPath, "test", ...args, ...files], {
    cwd: workspace,
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, NO_COLOR: "1" },
  })
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ])
  return { exitCode, output: `${stdout}\n${stderr}` }
}

beforeAll(async () => {
  workspaceScratch = await createScratchDir("admin-console-isolation-guard")
  workspace = workspaceScratch.path
  await writeFile(
    join(workspace, "preload.ts"),
    `import { requireIsolatedTestFiles } from ${JSON.stringify(guardModule)}\nrequireIsolatedTestFiles()\n`,
  )
  await writeFile(join(workspace, "bunfig.toml"), `[test]\npreload = ["./preload.ts"]\n`)
  const passingFile = `import { expect, it } from "bun:test"\nit("passes", () => { expect(true).toBe(true) })\n`
  await writeFile(join(workspace, "first.test.ts"), passingFile)
  await writeFile(join(workspace, "second.test.ts"), passingFile)
  await writeFile(join(workspace, "sentinel.txt"), "must survive")
  await writeFile(
    join(workspace, "teardown.test.ts"),
    [
      `import { afterEach, beforeEach, expect, it } from "bun:test"`,
      `import { createScratchDir, removeScratchDir } from ${JSON.stringify(scratchModule)}`,
      `let scratch = undefined`,
      `beforeEach(async () => { scratch = await createScratchDir("isolation-guard-teardown") })`,
      `afterEach(async () => { await removeScratchDir(scratch); scratch = undefined })`,
      `it("uses a scratch directory", () => { expect(scratch).toBeDefined() })`,
      "",
    ].join("\n"),
  )
}, WORKSPACE_HOOK_TIMEOUT_MS)

afterAll(async () => {
  if (workspaceScratch) await removeWorkspace(workspaceScratch)
}, SUBPROCESS_TEST_TIMEOUT_MS)

describe("admin-console test isolation guard", () => {
  it(
    "fails a multi-file run that shares one module registry, naming the isolated command",
    async () => {
      const result = await runBunTest([])
      expect(result.exitCode).not.toBe(0)
      expect(result.output).toContain("bun run test")
      expect(result.output).toContain("second.test.ts")
    },
    SUBPROCESS_TEST_TIMEOUT_MS,
  )

  it(
    "lets an isolated multi-file run pass",
    async () => {
      const result = await runBunTest(["--isolate"])
      expect(result.output).not.toContain("bun run test")
      expect(result.exitCode).toBe(0)
    },
    SUBPROCESS_TEST_TIMEOUT_MS,
  )

  it(
    "keeps the working directory when the guard skips a file's setup but its teardown still runs",
    async () => {
      const result = await runBunTest([], ["./first.test.ts", "./teardown.test.ts"])
      expect(result.exitCode).not.toBe(0)
      expect(result.output).toContain("teardown.test.ts")
      expect(existsSync(join(workspace, "sentinel.txt"))).toBe(true)
      expect(existsSync(join(workspace, "first.test.ts"))).toBe(true)
      expect(existsSync(join(workspace, "bunfig.toml"))).toBe(true)
    },
    SUBPROCESS_TEST_TIMEOUT_MS,
  )
})
