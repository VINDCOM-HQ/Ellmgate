import { spawn } from "node:child_process"
import fsSync from "node:fs"
import { WindowsSddl } from "./windows-sddl"

export namespace WindowsExecutableProbe {
  export class ProbeRefusedError extends Error {}

  const WINDOWS_FOLDER = /^[A-Za-z]:\\[^\\]+$/
  const POWERSHELL_RELATIVE = "\\System32\\WindowsPowerShell\\v1.0\\powershell.exe"
  const TIMEOUT_MS = 20_000

  export type Inspected = {
    readonly isDirectory: () => boolean
    readonly isFile: () => boolean
    readonly isSymbolicLink: () => boolean
  }
  export type Inspect = (target: string) => Inspected | undefined
  export type WindowsEnvironment = {
    readonly SystemRoot?: string
    readonly windir?: string
    readonly [name: string]: string | undefined
  }

  function lstatOrUndefined(target: string): Inspected | undefined {
    try {
      return fsSync.lstatSync(target)
    } catch {
      return undefined
    }
  }

  export function powershellPath(windowsFolder: string): string {
    return `${windowsFolder}${POWERSHELL_RELATIVE}`
  }

  function requireReal(target: string, inspect: Inspect, directory: boolean): void {
    const entry = inspect(target)
    if (!entry) throw new ProbeRefusedError(`${target} does not exist`)
    if (entry.isSymbolicLink()) throw new ProbeRefusedError(`${target} is a link`)
    if (directory ? !entry.isDirectory() : !entry.isFile()) {
      throw new ProbeRefusedError(`${target} has an unexpected file type`)
    }
  }

  export function windowsDirectory(env: WindowsEnvironment, inspect: Inspect = lstatOrUndefined): string {
    const values = [env.SystemRoot, env.windir].filter((value): value is string => !!value)
    const folder = values[0]
    if (!folder) throw new ProbeRefusedError("the process does not name its Windows folder")
    if (values.some((value) => !WINDOWS_FOLDER.test(value))) {
      throw new ProbeRefusedError("the Windows folder is not a folder at the root of a drive")
    }
    if (values.some((value) => value.toLowerCase() !== folder.toLowerCase())) {
      throw new ProbeRefusedError("SystemRoot and windir disagree")
    }
    if (folder.slice(3).toLowerCase() !== "windows") {
      throw new ProbeRefusedError(`${folder} is not the drive-root Windows folder`)
    }
    requireReal(folder, inspect, true)
    requireReal(powershellPath(folder), inspect, false)
    return folder
  }
  const FILE_NAME = /^[a-z][a-z-]*\.exe$/

  type Entry = { readonly kind: string; readonly reparse: boolean; readonly sddl: string; readonly path: string }

  export function script(fileName: string): string {
    if (!FILE_NAME.test(fileName)) throw new ProbeRefusedError(`unexpected executable name ${fileName}`)
    return [
      "$ErrorActionPreference = 'Stop'",
      "$sections = [System.Security.AccessControl.AccessControlSections]'Owner, Access'",
      "$programFiles = [Environment]::GetFolderPath('ProgramFiles')",
      `$target = [System.IO.Path]::Combine($programFiles, 'Ellmgate', '${fileName}')`,
      "$root = [System.IO.Path]::GetPathRoot($target)",
      '"ROOT`t$root"',
      '"DRIVE`t" + ([System.IO.DriveInfo]::new($root)).DriveType',
      "$parts = $target.Substring($root.Length).Split([char]'\\')",
      "$paths = @($root)",
      "$current = $root",
      "foreach ($part in $parts) { $current = [System.IO.Path]::Combine($current, $part); $paths += $current }",
      "foreach ($p in $paths) {",
      "  if ([System.IO.Directory]::Exists($p)) { $kind = 'D'; $sd = [System.IO.Directory]::GetAccessControl($p, $sections) }",
      "  elseif ([System.IO.File]::Exists($p)) { $kind = 'F'; $sd = [System.IO.File]::GetAccessControl($p, $sections) }",
      '  else { "M`t0`t`t$p"; continue }',
      "  $reparse = [int](([System.IO.File]::GetAttributes($p) -band [System.IO.FileAttributes]::ReparsePoint) -ne 0)",
      '  "$kind`t$reparse`t" + $sd.GetSecurityDescriptorSddlForm($sections) + "`t$p"',
      "}",
    ].join("\n")
  }

  export function runPowerShell(source: string): Promise<string> {
    const windowsFolder = windowsDirectory(process.env)
    return new Promise((resolve, reject) => {
      const encoded = Buffer.from(source, "utf16le").toString("base64")
      const args = ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", encoded]
      const child = spawn(powershellPath(windowsFolder), args, {
        env: { SystemRoot: windowsFolder },
        stdio: ["ignore", "pipe", "ignore"],
        windowsHide: true,
        timeout: TIMEOUT_MS,
      })
      const chunks: Buffer[] = []
      child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk))
      child.on("error", reject)
      child.on("close", (code) => {
        if (code === 0) resolve(Buffer.concat(chunks).toString("utf-8"))
        else reject(new ProbeRefusedError(`the security probe exited with code ${code ?? "null"}`))
      })
    })
  }

  function refuse(reason: string): never {
    throw new ProbeRefusedError(reason)
  }

  function header(lines: readonly string[], key: string): string {
    const line = lines.find((candidate) => candidate.startsWith(`${key}\t`))
    return line ? line.slice(key.length + 1) : refuse(`the security probe did not report ${key}`)
  }

  function entry(line: string): Entry {
    const fields = line.split("\t")
    if (fields.length !== 4) refuse("the security probe answered in an unexpected format")
    const [kind = "", reparse = "", sddl = "", path = ""] = fields
    return { kind, reparse: reparse !== "0", sddl, path }
  }

  function scopeAt(index: number, folders: number): WindowsSddl.Scope {
    if (index === folders) return "file"
    return index === folders - 1 ? "parent" : "ancestor"
  }

  function expectedChain(root: string, fileName: string, entries: readonly Entry[]): void {
    const last = entries.at(-1)
    if (entries.length < 3 || !last || !last.path.toLowerCase().endsWith(`\\ellmgate\\${fileName}`)) {
      refuse("the security probe did not report the whole install path")
    }
    if (entries[0]?.path !== root) refuse("the security probe did not start at the volume root")
    entries.slice(1).forEach((candidate, index) => {
      const parent = entries[index]?.path ?? ""
      const prefix = parent.endsWith("\\") ? parent : `${parent}\\`
      const name = candidate.path.slice(prefix.length)
      if (!candidate.path.startsWith(prefix) || name.length === 0 || name.includes("\\")) {
        refuse("the security probe skipped a folder on the install path")
      }
    })
  }

  export type Missing = { readonly missing: string }

  export function evaluate(output: string, fileName: string): string | Missing {
    const lines = output.split(/\r?\n/).filter((line) => line.length > 0)
    const root = header(lines, "ROOT")
    if (!/^[A-Za-z]:\\$/.test(root) || header(lines, "DRIVE") !== "Fixed") {
      refuse("the install folder is not on a local fixed volume")
    }
    const entries = lines.filter((line) => /^[DFM]\t/.test(line)).map(entry)
    expectedChain(root, fileName, entries)
    if (entries.some((candidate) => candidate.kind === "M")) return { missing: entries.at(-1)?.path ?? root }
    const folders = entries.length - 1
    entries.forEach((candidate, index) => {
      if (candidate.reparse) refuse(`${candidate.path} is a reparse point`)
      if (candidate.kind !== (index === folders ? "F" : "D")) refuse(`${candidate.path} has an unexpected file type`)
      WindowsSddl.evaluate(candidate.sddl, scopeAt(index, folders))
    })
    return entries[folders]?.path ?? refuse("the security probe did not report the executable")
  }
}
