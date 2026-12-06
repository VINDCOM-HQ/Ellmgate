import { configValue } from "../git"
import { writeOut } from "../output"
import { expectedGitleaks, verifyScanner } from "../secrets"
import { HOOKS_PATH } from "../setup"
import { defaultCacheRoot, loadToolsLock } from "../tools-lock"
import type { Workspace } from "../workspace"
import { bunVersionProblem } from "./toolchain"

type Check = { readonly name: string; readonly ok: boolean; readonly detail: string; readonly required: boolean }

function hooksCheck(root: string): Check {
  const value = configValue(root, "core.hooksPath")
  return {
    name: "hooks",
    ok: value === HOOKS_PATH,
    detail:
      value === HOOKS_PATH
        ? `core.hooksPath is ${HOOKS_PATH}`
        : `core.hooksPath is ${value ?? "unset"}; run bun run guard:setup`,
    required: true,
  }
}

function bunCheck(root: string): Check {
  const problem = bunVersionProblem(root)
  return { name: "bun", ok: problem === null, detail: problem ?? `Bun ${Bun.version}`, required: true }
}

function scannerCheck(root: string): Check {
  try {
    const binary = expectedGitleaks(loadToolsLock(root), defaultCacheRoot())
    verifyScanner(binary)
    return { name: "gitleaks", ok: true, detail: `pinned binary verified at ${binary.path}`, required: true }
  } catch (error) {
    return {
      name: "gitleaks",
      ok: false,
      detail: error instanceof Error ? error.message : String(error),
      required: true,
    }
  }
}

function signingCheck(root: string): Check {
  const format = configValue(root, "gpg.format")
  const sign = configValue(root, "commit.gpgsign")
  const key = configValue(root, "user.signingkey")
  const ok = sign === "true" && key !== null
  return {
    name: "signing",
    ok,
    detail: ok ? `commits are signed (${format ?? "openpgp"})` : "commits are not signed; set up SSH commit signing",
    required: false,
  }
}

function overlayCheck(workspace: Workspace): Check {
  return {
    name: "overlay",
    ok: true,
    detail: workspace.overlay
      ? `private overlay active (${workspace.scope} scope)`
      : "no private overlay (Community scope)",
    required: false,
  }
}

export function doctor(workspace: Workspace): number {
  const root = workspace.root
  const checks = [hooksCheck(root), bunCheck(root), scannerCheck(root), signingCheck(root), overlayCheck(workspace)]
  for (const check of checks) {
    writeOut(`${check.ok ? "ok  " : check.required ? "FAIL" : "warn"}  ${check.name.padEnd(9)} ${check.detail}`)
  }
  writeOut(`ok    config    ${workspace.allowEntries.length} allowlist entries, guard.config.json valid`)
  return checks.every((check) => check.ok || !check.required) ? 0 : 1
}
