import os from "node:os"
import path from "node:path"
import { ManagedPathsSeam, SEAM_KEYS, readSeam } from "../security/runtime-seams"
import { TestIsolation } from "../security/test-isolation"

const UNIX_USER_DIR_NAME = "ellmgate"
const WINDOWS_USER_DIR_NAME = "Ellmgate"

export namespace ManagedPaths {
  export interface UserLayout {
    readonly root: string
    readonly storage: string
    readonly secure: string
    readonly state: string
    readonly logs: string
    readonly cache: string
    readonly prefs: string
    readonly tmp: string
    readonly managed: string
    readonly sandboxScratch: string
  }

  function seam(): ManagedPathsSeam | undefined {
    return readSeam(SEAM_KEYS.managedPaths, ManagedPathsSeam)
  }

  export function accountHome(): string {
    return os.userInfo().homedir
  }

  export function relativeUserRoot(platform: NodeJS.Platform = process.platform): readonly string[] {
    if (platform === "darwin") return ["Library", "Application Support", UNIX_USER_DIR_NAME]
    if (platform === "win32") return ["AppData", "Local", WINDOWS_USER_DIR_NAME]
    return [".local", "share", UNIX_USER_DIR_NAME]
  }

  export function userRootFor(home: string, platform: NodeJS.Platform = process.platform): string {
    const join = platform === "win32" ? path.win32.join : path.posix.join
    return join(home, ...relativeUserRoot(platform))
  }

  export function userLayout(root: string, platform: NodeJS.Platform = process.platform): UserLayout {
    const join = platform === "win32" ? path.win32.join : path.posix.join
    return {
      root,
      storage: join(root, "storage"),
      secure: join(root, "secure"),
      state: join(root, "state"),
      logs: join(root, "logs"),
      cache: join(root, "cache"),
      prefs: join(root, "prefs"),
      tmp: join(root, "tmp"),
      managed: join(root, "managed"),
      sandboxScratch: join(root, "managed-sandbox"),
    }
  }

  export function userDir(): string {
    const injected = seam()?.userDir
    if (injected) return path.resolve(injected)
    if (TestIsolation.isTestRuntime()) return TestIsolation.guardDir("user")
    return systemUserDir()
  }

  export function user(): UserLayout {
    return userLayout(userDir())
  }

  export function systemUserDir(): string {
    return userRootFor(accountHome())
  }
}
