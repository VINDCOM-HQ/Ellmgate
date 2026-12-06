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

export function loadPackageDotenv(
  mode: string,
  root: string,
  processEnv: Readonly<Record<string, string | undefined>> = process.env,
): Record<string, string> {
  if (mode === "local") {
    throw new Error('"local" cannot be used as a mode name because it collides with the .local dotenv suffix')
  }
  const fromFiles = dotenvFileNames(mode).reduce<Record<string, string>>(
    (merged, name) => ({ ...merged, ...readDotenv(root, name) }),
    {},
  )
  return { ...fromFiles, ...definedEntries(processEnv) }
}
