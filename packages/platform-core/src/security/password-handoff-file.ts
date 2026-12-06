import crypto from "node:crypto"
import fsSync from "node:fs"
import path from "node:path"
import { userRuntimeFolder } from "./user-runtime-folder"
import { WindowsExecutableProbe } from "./windows-executable-probe"

export namespace PasswordHandoffFile {
  export const MAX_BYTES = 1024
  export const FILE_NAME = "attach-password"

  export type Handoff = { readonly path: string; readonly folder: string; readonly dispose: () => void }

  export type Deps = {
    readonly platform: NodeJS.Platform
    readonly makeFolder: () => Promise<string>
    readonly writeFile: (target: string, data: string) => void
    readonly removeFile: (target: string) => void
    readonly removeFolder: (folder: string) => void
  }

  const CONTROL = /[\u0000-\u001f\u007f]/
  const FOLDER_NAME = /^[0-9a-f]{32}$/

  export function assertPassword(password: string): void {
    if (password.length === 0) throw new Error("the attach password is empty")
    if (CONTROL.test(password)) throw new Error("the attach password contains a control character")
    if (Buffer.byteLength(`${password}\n`, "utf-8") > MAX_BYTES) throw new Error("the attach password is too long")
  }

  export function windowsFolderScript(name: string): string {
    if (!FOLDER_NAME.test(name)) throw new Error("unexpected hand-off folder name")
    return [
      "$ErrorActionPreference = 'Stop'",
      "$base = [System.IO.Path]::Combine([Environment]::GetFolderPath('LocalApplicationData'), 'Ellmgate', 'terminal-handoff')",
      "[void][System.IO.Directory]::CreateDirectory($base)",
      `$target = [System.IO.Path]::Combine($base, '${name}')`,
      "if ([System.IO.Directory]::Exists($target) -or [System.IO.File]::Exists($target)) { throw 'the hand-off folder already exists' }",
      "$user = [System.Security.Principal.WindowsIdentity]::GetCurrent().User",
      "$system = [System.Security.Principal.SecurityIdentifier]::new('S-1-5-18')",
      "$inherit = [System.Security.AccessControl.InheritanceFlags]'ContainerInherit, ObjectInherit'",
      "$propagate = [System.Security.AccessControl.PropagationFlags]::None",
      "$allow = [System.Security.AccessControl.AccessControlType]::Allow",
      "$full = [System.Security.AccessControl.FileSystemRights]::FullControl",
      "$security = [System.Security.AccessControl.DirectorySecurity]::new()",
      "$security.SetOwner($user)",
      "$security.SetAccessRuleProtection($true, $false)",
      "$security.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new($user, $full, $inherit, $propagate, $allow))",
      "$security.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new($system, $full, $inherit, $propagate, $allow))",
      "[void][System.IO.Directory]::CreateDirectory($target, $security)",
      '"FOLDER`t$target"',
    ].join("\n")
  }

  async function windowsFolder(): Promise<string> {
    const name = crypto.randomBytes(16).toString("hex")
    const output = await WindowsExecutableProbe.runPowerShell(windowsFolderScript(name))
    const line = output.split(/\r?\n/).find((candidate) => candidate.startsWith("FOLDER\t"))
    const folder = line?.slice("FOLDER\t".length) ?? ""
    if (!path.win32.isAbsolute(folder) || path.win32.basename(folder) !== name) {
      throw new Error("the private hand-off folder could not be created")
    }
    const entry = fsSync.lstatSync(folder)
    if (entry.isSymbolicLink() || !entry.isDirectory()) throw new Error("the hand-off folder is not a plain folder")
    return folder
  }

  export function defaultDeps(unixBase: () => string = () => userRuntimeFolder()): Deps {
    return {
      platform: process.platform,
      makeFolder: async () =>
        process.platform === "win32" ? windowsFolder() : fsSync.mkdtempSync(path.join(unixBase(), "ellmgate-tui-")),
      writeFile: (target, data) => fsSync.writeFileSync(target, data, { encoding: "utf-8", flag: "wx", mode: 0o600 }),
      removeFile: (target) => fsSync.rmSync(target, { force: true }),
      removeFolder: (folder) => {
        try {
          fsSync.rmdirSync(folder)
        } catch {
          return
        }
      },
    }
  }

  export async function create(password: string, deps: Deps = defaultDeps()): Promise<Handoff> {
    assertPassword(password)
    const folder = await deps.makeFolder()
    const target = deps.platform === "win32" ? path.win32.join(folder, FILE_NAME) : path.join(folder, FILE_NAME)
    const state = { disposed: false }
    const dispose = (): void => {
      if (state.disposed) return
      state.disposed = true
      try {
        deps.removeFile(target)
      } finally {
        deps.removeFolder(folder)
      }
    }
    try {
      deps.writeFile(target, `${password}\n`)
    } catch (error) {
      dispose()
      throw error
    }
    return { path: target, folder, dispose }
  }
}
