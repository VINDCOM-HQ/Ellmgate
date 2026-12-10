import { readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { parse } from "dotenv"

export function dotenvFileNames(mode: string): readonly string[] {
  return [".env", ".env.local", `.env.${mode}`, `.env.${mode}.local`]
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}

function readDotenv(root: string, name: string): Record<string, string> {
  const path = join(root, name)
  return isFile(path) ? parse(readFileSync(path)) : {}
}

function definedEntries(env: Readonly<Record<string, string | undefined>>): Record<string, string> {
  return Object.fromEntries(Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined))
}

export const PACKAGE_DOTENV_DISABLED_KEY = "ADMIN_CONSOLE_DOTENV_DISABLED"

export function packageDotenvDisabled(processEnv: Readonly<Record<string, string | undefined>> = process.env): boolean {
  const flag = processEnv[PACKAGE_DOTENV_DISABLED_KEY]?.trim().toLowerCase()
  return flag === "1" || flag === "true"
}

export function loadPackageDotenv(
  mode: string,
  root: string,
  processEnv: Readonly<Record<string, string | undefined>> = process.env,
): Record<string, string> {
  if (mode === "local") {
    throw new Error('"local" cannot be used as a mode name because it collides with the .local dotenv suffix')
  }
  if (packageDotenvDisabled(processEnv)) return definedEntries(processEnv)
  const fromFiles = dotenvFileNames(mode).reduce<Record<string, string>>(
    (merged, name) => ({ ...merged, ...readDotenv(root, name) }),
    {},
  )
  return { ...fromFiles, ...definedEntries(processEnv) }
}
