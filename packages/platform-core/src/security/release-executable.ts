import fsSync from "node:fs"
import path from "node:path"
import { spawnSync } from "node:child_process"
import { RELEASE_TEAM_ID } from "./keychain-helper-client"
import { inspectTrustedFile } from "./protected-path"
import { WindowsExecutableProbe } from "./windows-executable-probe"

export namespace ReleaseExecutable {
  export const NOT_INSTALLED = "Install the Ellmgate package from your administrator."
  export const MACOS_INSTALL_DIR = "/Library/Application Support/ellmgate/bin"
  export const LINUX_INSTALL_DIR = "/usr/bin"

  export type LaunchName = "ellmgate-engine" | "ellmgate-tui"
  export type HelperName = "ellmgate-netproxy" | "ellmgate-sandbox"
  export type Name = LaunchName | HelperName

  export function engineHelpers(platform: NodeJS.Platform): HelperName[] {
    return platform === "win32" ? ["ellmgate-netproxy", "ellmgate-sandbox"] : ["ellmgate-netproxy"]
  }

  export type Deps = {
    readonly platform: NodeJS.Platform
    readonly inspect: (target: string) => { readonly mode: number }
    readonly readUidMap: () => string
    readonly codesign: (args: string[]) => { readonly status: number | null }
    readonly powershell: (script: string) => Promise<string>
  }

  export class RefusedError extends Error {
    constructor(reason: string) {
      super(`${reason}. ${NOT_INSTALLED}`)
      this.name = "ReleaseExecutableRefusedError"
    }
  }

  const DEVELOPER_ID_LEAF_OID = "1.2.840.113635.100.6.1.13"
  const CODESIGN_PATH = "/usr/bin/codesign"
  const UID_MAP_PATH = "/proc/self/uid_map"

  export function releaseTeamRequirement(): string {
    return `anchor apple generic and certificate leaf[field.${DEVELOPER_ID_LEAF_OID}] /* exists */ and certificate leaf[subject.OU] = "${RELEASE_TEAM_ID}"`
  }

  export function defaultDeps(): Deps {
    return {
      platform: process.platform,
      inspect: (target) => ({ mode: Number(inspectTrustedFile(target, { trustedOwnerUid: 0 }).stat.mode) }),
      readUidMap: () => fsSync.readFileSync(UID_MAP_PATH, "utf-8"),
      codesign: (args) => {
        const result = spawnSync(CODESIGN_PATH, args, { env: {}, encoding: "utf-8", timeout: 20_000 })
        return { status: result.error ? null : result.status }
      },
      powershell: (script) => WindowsExecutableProbe.runPowerShell(script),
    }
  }

  function reasonOf(error: unknown): string {
    return error instanceof Error ? error.message : String(error)
  }

  function missing(error: unknown): boolean {
    return error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "ENOTDIR")
  }

  function identityUidMap(text: string): boolean {
    const lines = text.split("\n").filter((line) => line.trim().length > 0)
    return lines.length === 1 && lines[0]?.trim().split(/\s+/).join(" ") === "0 0 4294967295"
  }

  export function verifyUnixExecutable(target: string, deps: Deps): void {
    if (deps.platform === "linux") {
      const map = (() => {
        try {
          return deps.readUidMap()
        } catch {
          throw new RefusedError("the user namespace of this process could not be checked")
        }
      })()
      if (!identityUidMap(map)) throw new RefusedError("installed programs are not trusted inside a user namespace")
    }
    const inspected = (() => {
      try {
        return deps.inspect(target)
      } catch (error) {
        if (missing(error)) throw new RefusedError(`the Ellmgate program is not installed at ${target}`)
        throw new RefusedError(reasonOf(error))
      }
    })()
    if ((inspected.mode & 0o111) === 0) throw new RefusedError(`${target} is not marked executable`)
    if (deps.platform !== "darwin") return
    const verified = deps.codesign(["--verify", "--strict", `-R=${releaseTeamRequirement()}`, "--", target])
    if (verified.status !== 0) {
      throw new RefusedError(`${target} is not signed by the Ellmgate release team (${RELEASE_TEAM_ID})`)
    }
  }

  async function windowsPath(name: Name, deps: Deps): Promise<string> {
    const fileName = `${name}.exe`
    try {
      const outcome = WindowsExecutableProbe.evaluate(
        await deps.powershell(WindowsExecutableProbe.script(fileName)),
        fileName,
      )
      if (typeof outcome !== "string") {
        throw new RefusedError(`the Ellmgate program is not installed at ${outcome.missing}`)
      }
      return outcome
    } catch (error) {
      if (error instanceof RefusedError) throw error
      throw new RefusedError(reasonOf(error))
    }
  }

  export async function trustedPath(name: Name, deps: Deps = defaultDeps()): Promise<string> {
    switch (deps.platform) {
      case "win32":
        return windowsPath(name, deps)
      case "darwin":
      case "linux": {
        const folder = deps.platform === "darwin" ? MACOS_INSTALL_DIR : LINUX_INSTALL_DIR
        const target = path.posix.join(folder, name)
        verifyUnixExecutable(target, deps)
        return target
      }
      default:
        throw new RefusedError(`Ellmgate has no protected install location on ${deps.platform}`)
    }
  }

  export async function trustedLaunchPath(name: LaunchName, deps: Deps = defaultDeps()): Promise<string> {
    const launched = await trustedPath(name, deps)
    if (name !== "ellmgate-engine") return launched
    for (const helper of engineHelpers(deps.platform)) await trustedPath(helper, deps)
    return launched
  }
}
