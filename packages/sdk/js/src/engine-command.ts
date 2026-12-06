import { statSync } from "node:fs"
import path from "node:path"

export type ProcessEnv = Record<string, string | undefined>
export type EngineCommand = [program: string, ...args: string[]]

const DEFAULT_ENGINE_PROGRAM = "ellmgate-engine"
const COMMAND_OVERRIDE_VARIABLE = "ELLMGATE_SERVE_COMMAND"
const WINDOWS_FALLBACK_ROOT = "C:/Windows"
const DRIVE_ROOTED = /^[A-Za-z]:[\\/]/

function lookupVariable(env: ProcessEnv, name: string): string | undefined {
  const match = Object.entries(env).find(([key]) => key.toUpperCase() === name)
  return match?.[1]
}

function toCommand(parts: readonly string[] | undefined): EngineCommand | undefined {
  if (!parts || parts.length === 0 || !parts[0]) return undefined
  const [program, ...args] = parts
  return [program, ...args]
}

function invalidOverride(): Error {
  return new Error(`${COMMAND_OVERRIDE_VARIABLE} is not a valid JSON array of strings`)
}

function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((part) => typeof part === "string")
}

function parseJsonCommand(text: string): string[] {
  const decoded = (() => {
    try {
      return JSON.parse(text) as unknown
    } catch {
      throw invalidOverride()
    }
  })()
  if (!isStringList(decoded)) throw invalidOverride()
  return decoded
}

function commandFromOverride(raw: string | undefined): string[] {
  const text = (raw ?? "").trim()
  if (text.startsWith("[")) return parseJsonCommand(text)
  return text.split(/\s+/).filter(Boolean)
}

function isRegularFile(candidate: string): boolean {
  try {
    return statSync(candidate).isFile()
  } catch {
    return false
  }
}

function executableNames(program: string): string[] {
  const needsSuffix = process.platform === "win32" && path.extname(program) === ""
  return needsSuffix ? [`${program}.exe`] : [program]
}

function absoluteSearchPath(env: ProcessEnv): string[] {
  return (lookupVariable(env, "PATH") ?? "").split(path.delimiter).filter((entry) => path.isAbsolute(entry))
}

export function resolveExecutable(program: string, env: ProcessEnv = process.env): string {
  if (path.isAbsolute(program)) return program
  if (/[\\/]/.test(program)) throw new Error(`refusing relative command path "${program}": use an absolute path`)
  const found = absoluteSearchPath(env)
    .flatMap((directory) => executableNames(program).map((name) => path.join(directory, name)))
    .find(isRegularFile)
  if (!found) throw new Error(`could not find ${program} on PATH: install it or pass an absolute command`)
  return found
}

export function resolveEngineCommand(
  explicit: readonly string[] | undefined,
  env: ProcessEnv = process.env,
): EngineCommand {
  const chosen = toCommand(explicit) ??
    toCommand(commandFromOverride(env[COMMAND_OVERRIDE_VARIABLE])) ?? [DEFAULT_ENGINE_PROGRAM]
  const [program, ...args] = chosen
  return [resolveExecutable(program, env), ...args]
}

export function taskkillPath(env: ProcessEnv = process.env): string {
  const systemRoot = lookupVariable(env, "SYSTEMROOT")
  const root = systemRoot && DRIVE_ROOTED.test(systemRoot) ? systemRoot : WINDOWS_FALLBACK_ROOT
  return path.win32.join(root, "System32", "taskkill.exe")
}
