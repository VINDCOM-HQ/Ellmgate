import path from "path"
import { AuthMode } from "@vindcom/platform-core/auth/auth-mode"

export type LaunchSetting = "cliPath" | "tuiPath" | "devServerUrl"

export namespace ReleasePolicy {
  export type Build = "release" | "development"
  export type SettingReader = (key: LaunchSetting) => string | undefined
  export type Environment = Readonly<Record<string, string | undefined>>
  export type BinaryChoice =
    | { readonly ok: true; readonly path: string }
    | { readonly ok: false; readonly reason: string }

  export const LAUNCH_SETTINGS: readonly LaunchSetting[] = ["cliPath", "tuiPath", "devServerUrl"]

  const SIDECAR_ENV_ALLOWLIST: ReadonlySet<string> = new Set([
    "PATH",
    "PATHEXT",
    "SYSTEMROOT",
    "SYSTEMDRIVE",
    "WINDIR",
    "COMSPEC",
    "TEMP",
    "TMP",
    "TMPDIR",
    "HOME",
    "USERPROFILE",
    "HOMEDRIVE",
    "HOMEPATH",
    "LOCALAPPDATA",
    "APPDATA",
    "PROGRAMDATA",
    "PROGRAMFILES",
    "PROGRAMFILES(X86)",
    "LANG",
    "LANGUAGE",
    "TZ",
    "USER",
    "USERNAME",
    "LOGNAME",
    "SHELL",
    "TERM",
    "NUMBER_OF_PROCESSORS",
    "PSMODULEPATH",
    "ELLMGATE_ENGINE_TLS_CERT_FILE",
    "ELLMGATE_ENGINE_TLS_KEY_FILE",
  ])

  export function build(productionMode: boolean): Build {
    if (typeof ELLMGATE_RELEASE_BUILD !== "undefined" && ELLMGATE_RELEASE_BUILD === true) return "release"
    return productionMode ? "release" : "development"
  }

  export function developerSetting(kind: Build, key: LaunchSetting, read: SettingReader): string | undefined {
    if (typeof ELLMGATE_RELEASE_BUILD !== "undefined" && ELLMGATE_RELEASE_BUILD === true) return undefined
    if (kind === "release") return undefined
    const value = read(key)?.trim()
    return value ? value : undefined
  }

  export function devServerUrl(kind: Build, read: SettingReader, env: Environment): string | undefined {
    if (typeof ELLMGATE_RELEASE_BUILD !== "undefined" && ELLMGATE_RELEASE_BUILD === true) return undefined
    if (kind === "release") return undefined
    return developerSetting(kind, "devServerUrl", read) ?? (env.ELLMGATE_DEV_SERVER_URL?.trim() || undefined)
  }

  export function allowsLoopbackHttp(kind: Build): boolean {
    if (typeof ELLMGATE_RELEASE_BUILD !== "undefined" && ELLMGATE_RELEASE_BUILD === true) return false
    return kind === "development" && process.env.ELLMGATE_ENV === "development" && process.env.NODE_ENV !== "production"
  }

  export function acceptsConsoleUrl(kind: Build, url: string): boolean {
    return AuthMode.isSecureUrl(url, allowsLoopbackHttp(kind))
  }

  export function bundledBinary(extensionPath: string, name: string, platform: NodeJS.Platform): string {
    return path.join(extensionPath, "bin", platform === "win32" ? `${name}.exe` : name)
  }

  export type InstalledBinary = "ellmgate-engine" | "ellmgate-tui"

  async function installedChoice(
    name: InstalledBinary,
    installed: (name: InstalledBinary) => Promise<string>,
  ): Promise<BinaryChoice> {
    try {
      return { ok: true, path: await installed(name) }
    } catch (error) {
      return { ok: false, reason: error instanceof Error ? error.message : String(error) }
    }
  }

  export async function binary(input: {
    readonly build: Build
    readonly name: InstalledBinary
    readonly bundled: string
    readonly bundledExists: boolean
    readonly configured?: string
    readonly installed: (name: InstalledBinary) => Promise<string>
  }): Promise<BinaryChoice> {
    if (typeof ELLMGATE_RELEASE_BUILD !== "undefined" && ELLMGATE_RELEASE_BUILD === true) {
      return installedChoice(input.name, input.installed)
    }
    if (input.build === "release") return installedChoice(input.name, input.installed)
    if (input.configured) return { ok: true, path: input.configured }
    return { ok: true, path: input.bundledExists ? input.bundled : input.name }
  }

  export function signInFlowEnvironment(kind: Build, env: Environment): string | undefined {
    if (typeof ELLMGATE_RELEASE_BUILD !== "undefined" && ELLMGATE_RELEASE_BUILD === true) return undefined
    return kind === "release" ? undefined : env.ELLMGATE_SSO_FLOW
  }

  function allowedSidecarKey(key: string): boolean {
    const upper = key.toUpperCase()
    return SIDECAR_ENV_ALLOWLIST.has(upper) || upper.startsWith("LC_") || upper.startsWith("PROCESSOR_")
  }

  function defined(entries: Array<[string, string | undefined]>): Array<[string, string]> {
    return entries.filter((entry): entry is [string, string] => typeof entry[1] === "string")
  }

  export function sidecarEnv(
    kind: Build,
    parent: Environment,
    own: Readonly<Record<string, string>>,
  ): Record<string, string> {
    const passthrough =
      !(typeof ELLMGATE_RELEASE_BUILD !== "undefined" && ELLMGATE_RELEASE_BUILD === true) && kind === "development"
    const inherited = defined(Object.entries(parent)).filter(([key]) => passthrough || allowedSidecarKey(key))
    return { ...Object.fromEntries(inherited), ...own }
  }
}
