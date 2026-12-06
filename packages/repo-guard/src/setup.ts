import { existsSync, realpathSync } from "node:fs"
import { join } from "node:path"
import { configValue, gitRaw, topLevel } from "./git"
import { writeErr, writeOut } from "./output"

export const HOOKS_PATH = ".githooks"

export type SetupStatus = "configured" | "unchanged" | "skipped" | "refused"
export type SetupOutcome = { readonly status: SetupStatus; readonly message: string }

type Env = Readonly<Record<string, string | undefined>>

function isCi(env: Env): boolean {
  const value = env.CI
  return value !== undefined && value !== "" && value !== "0" && value.toLowerCase() !== "false"
}

function samePath(left: string, right: string): boolean {
  const normalise = (path: string) => {
    const real = realpathSync.native(path)
    return process.platform === "win32" ? real.toLowerCase() : real
  }
  return normalise(left) === normalise(right)
}

export function runSetup(cwd: string, options: { readonly fromPrepare: boolean; readonly env: Env }): SetupOutcome {
  if (options.fromPrepare && isCi(options.env))
    return { status: "skipped", message: "CI is set; hooks are not installed in CI" }
  if (options.env.GIT_DIR || options.env.GIT_WORK_TREE) {
    return { status: "refused", message: "GIT_DIR or GIT_WORK_TREE is set; run setup from a plain checkout" }
  }
  const top = topLevel(cwd)
  if (top === null) {
    return options.fromPrepare
      ? { status: "skipped", message: "not inside a git checkout" }
      : { status: "refused", message: "not inside a git checkout" }
  }
  if (!samePath(top, cwd)) return { status: "refused", message: "run setup from the repository top level" }
  if (!existsSync(join(top, HOOKS_PATH))) return { status: "refused", message: `${HOOKS_PATH} is missing` }
  if (configValue(cwd, "core.hooksPath") === HOOKS_PATH) {
    return { status: "unchanged", message: `core.hooksPath is already ${HOOKS_PATH}` }
  }
  const result = gitRaw(cwd, ["config", "--local", "core.hooksPath", HOOKS_PATH])
  if (result.status !== 0) return { status: "refused", message: `git config failed: ${result.stderr.trim()}` }
  return { status: "configured", message: `core.hooksPath set to ${HOOKS_PATH} for this clone` }
}

export function setupMain(argv: readonly string[]): number {
  const fromPrepare = argv.includes("--from-prepare")
  const outcome = runSetup(process.cwd(), { fromPrepare, env: process.env })
  if (outcome.status === "refused") {
    writeErr(`repo-guard setup refused: ${outcome.message}`)
    return fromPrepare ? 0 : 1
  }
  writeOut(`repo-guard setup: ${outcome.message}`)
  if (!fromPrepare) writeOut("Next: bun run guard:bootstrap (pinned gitleaks), then bun run guard:doctor")
  return 0
}

if (import.meta.main) process.exit(setupMain(process.argv.slice(2)))
