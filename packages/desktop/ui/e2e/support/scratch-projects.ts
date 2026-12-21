import { execFileSync } from "node:child_process"
import { writeFile } from "node:fs/promises"
import { join } from "node:path"
import {
  createScratchDir,
  removeScratchDescendant,
  removeScratchDir,
  type ScratchDir,
} from "@vindcom/platform-core/testing/scratch-dir"

const ownedProjects = new Map<string, ScratchDir>()

export const SCRATCH_PROJECT_PREFIX = "ellmgate-e2e-project"

const GIT_IDENTITY = ["-c", "user.name=e2e", "-c", "user.email=e2e@example.com"]

function git(cwd: string, args: readonly string[]): void {
  execFileSync("git", [...args], { cwd, stdio: "ignore" })
}

function harnessSandbox(): ScratchDir | undefined {
  const path = process.env.ELLMGATE_E2E_SANDBOX_DIR
  const token = process.env.ELLMGATE_E2E_SANDBOX_TOKEN
  if (!path || !token) return undefined
  return { path, token }
}

export async function createTestProject(options: { git?: boolean } = {}): Promise<string> {
  const scratch = await createScratchDir(SCRATCH_PROJECT_PREFIX)
  ownedProjects.set(scratch.path, scratch)

  await initialiseTestProject(scratch.path, options.git !== false)
  return scratch.path
}

export async function initialiseTestProject(directory: string, useGit = true): Promise<void> {
  await writeFile(join(directory, "README.md"), "# e2e\n")
  if (!useGit) return
  git(directory, ["init"])
  git(directory, ["add", "-A"])
  git(directory, [...GIT_IDENTITY, "commit", "--allow-empty", "-m", "init"])
}

export async function cleanupTestProject(directory: string): Promise<void> {
  const owned = ownedProjects.get(directory)
  if (owned) {
    ownedProjects.delete(directory)
    await removeScratchDir(owned)
    return
  }

  const sandbox = harnessSandbox()
  if (sandbox) {
    await removeScratchDescendant(sandbox, directory)
    return
  }

  process.emitWarning(
    `Kept ${directory}: it was not created by this run and no e2e sandbox is configured (use script/e2e-local.ts)`,
  )
}
