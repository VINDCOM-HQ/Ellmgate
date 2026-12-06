import { spawnSync } from "node:child_process"
import fsSync from "node:fs"
import path from "node:path"

const SYSTEM_TEMP = "/tmp"
const GETCONF_PATH = "/usr/bin/getconf"

type FolderStat = {
  readonly uid: number
  readonly mode: number
  readonly isDirectory: () => boolean
  readonly isSymbolicLink: () => boolean
}

export type UserRuntimeFolderDeps = {
  readonly platform: NodeJS.Platform
  readonly uid: number | undefined
  readonly darwinUserTempDir: () => string | undefined
  readonly lstat: (target: string) => FolderStat | undefined
}

export function defaultUserRuntimeFolderDeps(): UserRuntimeFolderDeps {
  return {
    platform: process.platform,
    uid: process.getuid?.(),
    darwinUserTempDir: () => {
      const result = spawnSync(GETCONF_PATH, ["DARWIN_USER_TEMP_DIR"], { env: {}, encoding: "utf-8", timeout: 5_000 })
      return result.status === 0 ? result.stdout.trim() : undefined
    },
    lstat: (target) => {
      try {
        return fsSync.lstatSync(target)
      } catch {
        return undefined
      }
    },
  }
}

function privateFolder(candidate: string | undefined, deps: UserRuntimeFolderDeps): string | undefined {
  if (!candidate || !path.posix.isAbsolute(candidate) || deps.uid === undefined) return undefined
  const folder = candidate.length > 1 ? candidate.replace(/\/+$/, "") : candidate
  const stat = deps.lstat(folder)
  if (!stat || stat.isSymbolicLink() || !stat.isDirectory()) return undefined
  if (stat.uid !== deps.uid || (stat.mode & 0o077) !== 0) return undefined
  return folder
}

function osUserFolder(deps: UserRuntimeFolderDeps): string | undefined {
  if (deps.platform === "darwin") return deps.darwinUserTempDir()
  if (deps.platform === "linux" && deps.uid !== undefined) return `/run/user/${deps.uid}`
  return undefined
}

export function userRuntimeFolder(deps: UserRuntimeFolderDeps = defaultUserRuntimeFolderDeps()): string {
  return privateFolder(osUserFolder(deps), deps) ?? SYSTEM_TEMP
}
