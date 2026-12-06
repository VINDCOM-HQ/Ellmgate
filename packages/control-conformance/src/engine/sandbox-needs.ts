import { existsSync } from "node:fs"
import type { ControlCase } from "../case/schema"
import { run } from "../stack/processes"
import { SANDBOX_HELPER, verifiedHelper } from "./helpers"
import { machineLaneAvailability, systemDocker } from "./machine-lane"

export type NeedCheck = { readonly available: true } | { readonly available: false; readonly reason: string }

export type NeedDeps = {
  readonly platform: NodeJS.Platform
  readonly which: (command: string) => string | null
  readonly run: (argv: readonly string[]) => { readonly ok: boolean; readonly output: string }
  readonly exists: (path: string) => boolean
  readonly helper: string
  readonly machineLane: () => NeedCheck
}

export const MACOS_SANDBOX_EXEC = "/usr/bin/sandbox-exec"

const AVAILABLE: NeedCheck = { available: true }

function firstLine(output: string): string {
  return output.trim().split(/\r?\n/)[0]?.slice(0, 200) ?? ""
}

function adapter(deps: NeedDeps): NeedCheck {
  if (deps.platform === "win32") {
    return deps.exists(deps.helper)
      ? AVAILABLE
      : { available: false, reason: `the Windows sandbox helper ${SANDBOX_HELPER}.exe was not built for this run` }
  }
  if (deps.platform === "darwin") {
    return deps.exists(MACOS_SANDBOX_EXEC)
      ? AVAILABLE
      : { available: false, reason: `${MACOS_SANDBOX_EXEC} is missing, so the engine has no macOS sandbox adapter` }
  }
  if (deps.platform !== "linux")
    return { available: false, reason: `the engine has no sandbox adapter on ${deps.platform}` }
  const bwrap = deps.which("bwrap")
  if (bwrap === null)
    return { available: false, reason: "bwrap is not installed, so the engine has no Linux sandbox adapter" }
  const probe = deps.run([bwrap, "--unshare-all", "--die-with-parent", "--ro-bind", "/", "/", "true"])
  return probe.ok
    ? AVAILABLE
    : { available: false, reason: `bwrap cannot create a sandbox on this host: ${firstLine(probe.output)}` }
}

function loopbackFilter(deps: NeedDeps): NeedCheck {
  if (deps.platform !== "win32") return AVAILABLE
  if (!deps.exists(deps.helper)) return adapter(deps)
  const status = deps.run([deps.helper, "firewall-status"])
  return status.ok
    ? AVAILABLE
    : {
        available: false,
        reason:
          "the Windows sandbox firewall component is not installed (ellmgate-sandbox.exe firewall-status is not ready), so the helper withholds the loopback exemption a proxied sandbox needs; an administrator runs ellmgate-sandbox.exe install-firewall once per machine",
      }
}

export function checkNeed(need: ControlCase.Need, deps: NeedDeps): NeedCheck {
  if (need === "machine-scope") return deps.machineLane()
  return need === "sandbox" ? adapter(deps) : loopbackFilter(deps)
}

export function unmetNeed(
  needs: readonly ControlCase.Need[],
  check: (need: ControlCase.Need) => NeedCheck,
): string | null {
  const unmet = needs.map(check).find((result) => !result.available)
  return unmet === undefined || unmet.available ? null : unmet.reason
}

export function hostNeeds(
  stateDir: string,
  repoRoot: string,
  preCommit = false,
): (need: ControlCase.Need) => NeedCheck {
  const deps: NeedDeps = {
    platform: process.platform,
    which: (command) => Bun.which(command),
    run: (argv) => run(argv, repoRoot),
    exists: existsSync,
    helper: verifiedHelper(stateDir, SANDBOX_HELPER),
    machineLane: () => machineLaneAvailability(systemDocker(), { platform: process.platform, preCommit }, process.env),
  }
  const seen = new Map<ControlCase.Need, NeedCheck>()
  return (need) => {
    const known = seen.get(need)
    if (known !== undefined) return known
    const checked = checkNeed(need, deps)
    seen.set(need, checked)
    return checked
  }
}
