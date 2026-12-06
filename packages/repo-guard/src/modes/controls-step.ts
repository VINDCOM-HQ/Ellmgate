import { spawnSync } from "node:child_process"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { writeErr } from "../output"
import type { RuleId } from "../types"

export const CONTROLS_CLI = join("packages", "control-conformance", "src", "cli.ts")

const DEFAULT_TIMEOUT_MINUTES = 30

export function controlsTimeoutMs(raw: string | undefined): number {
  const minutes = raw === undefined ? DEFAULT_TIMEOUT_MINUTES : Number.parseInt(raw, 10)
  return (Number.isInteger(minutes) && minutes > 0 ? minutes : DEFAULT_TIMEOUT_MINUTES) * 60_000
}

export type ControlsRunner = (root: string, args: readonly string[]) => number

const runCli: ControlsRunner = (root, args) => {
  const result = spawnSync(process.execPath, [join(root, CONTROLS_CLI), ...args], {
    cwd: root,
    stdio: "inherit",
    windowsHide: true,
    timeout: controlsTimeoutMs(process.env.GUARD_CONTROLS_TIMEOUT_MINUTES),
  })
  if (result.error !== undefined) writeErr(`Control conformance did not finish: ${result.error.message}`)
  return result.status ?? 1
}

export function controlsArgs(skip: ReadonlySet<RuleId>): string[] | null {
  if (skip.has("controls")) return null
  return skip.has("controls-live") ? ["pre-commit", "--skip-live"] : ["pre-commit"]
}

export function controlsStep(root: string, skip: ReadonlySet<RuleId>, runner: ControlsRunner = runCli): boolean {
  const args = controlsArgs(skip)
  if (args === null) return true
  if (!existsSync(join(root, CONTROLS_CLI))) return true
  const status = runner(root, args)
  if (status !== 0) {
    writeErr(
      "Control conformance failed for the staged changes. Fix the control, or set GUARD_SKIP=controls (recorded in the commit message; develop CI still runs it).",
    )
  }
  return status === 0
}
