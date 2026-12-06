import { spawnSync } from "node:child_process"
import { mkdirSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import {
  createScratchDirSync,
  removeScratchDirSync,
  type ScratchDir,
} from "../../../platform-core/src/testing/scratch-dir"
import { guardEnv } from "../git"

export type TempRepo = {
  readonly path: string
  readonly git: (args: readonly string[], input?: string) => string
  readonly write: (relative: string, content: string | Uint8Array) => void
  readonly commit: (message: string) => string
  readonly dispose: () => void
}

function isolatedEnv(scratch: ScratchDir): Record<string, string> {
  const globalConfig = join(scratch.path, "gitconfig-global")
  writeFileSync(globalConfig, "")
  const inherited = Object.entries(guardEnv()).filter(([key]) => key !== "GIT_INDEX_FILE")
  return {
    ...Object.fromEntries(inherited),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: globalConfig,
    GIT_AUTHOR_NAME: "Guard Test",
    GIT_AUTHOR_EMAIL: "guard-test@example.com",
    GIT_COMMITTER_NAME: "Guard Test",
    GIT_COMMITTER_EMAIL: "guard-test@example.com",
  }
}

export function createTempRepo(prefix = "repo-guard-test"): TempRepo {
  const scratch = createScratchDirSync(prefix)
  const env = isolatedEnv(scratch)
  const repoPath = join(scratch.path, "repo")
  mkdirSync(repoPath, { recursive: true })
  const git = (args: readonly string[], input?: string): string => {
    const result = spawnSync("git", [...args], { cwd: repoPath, env, input, encoding: "utf8" })
    if (result.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`)
    return result.stdout
  }
  git(["init", "--quiet", "--initial-branch=main"])
  git(["config", "core.autocrlf", "false"])
  git(["config", "commit.gpgsign", "false"])
  const write = (relative: string, content: string | Uint8Array): void => {
    const target = join(repoPath, relative)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, content)
  }
  const commit = (message: string): string => {
    git(["commit", "--quiet", "-m", message])
    return git(["rev-parse", "HEAD"]).trim()
  }
  return { path: repoPath, git, write, commit, dispose: () => removeScratchDirSync(scratch) }
}

export function withTempEnv<T>(env: Readonly<Record<string, string>>, run: () => T): T {
  const previous = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]))
  Object.assign(process.env, env)
  try {
    return run()
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}
