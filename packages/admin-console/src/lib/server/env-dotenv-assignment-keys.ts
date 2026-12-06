import { existsSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { dotenvFileNames } from "./package-dotenv"

const ASSIGN_LINE = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/

const VITE_ENV_FILENAMES = dotenvFileNames

let assignmentKeysCache: { signature: string; keys: Set<string> } | null = null

function envFilesSignature(root: string, mode: string): string {
  const parts: string[] = []
  for (const n of VITE_ENV_FILENAMES(mode)) {
    const p = join(root, n)
    if (!existsSync(p)) continue
    try {
      parts.push(`${n}:${statSync(p).mtimeMs}`)
    } catch {
      parts.push(`${n}:err`)
    }
  }
  return parts.join("|")
}

export function parseAssignmentKeysFromEnvText(text: string): Set<string> {
  const keys = new Set<string>()
  for (const line of text.split("\n")) {
    const t = line.trim()
    if (!t || t.startsWith("#")) continue
    const m = ASSIGN_LINE.exec(t)
    if (m) keys.add(m[1]!)
  }
  return keys
}

export function collectAssignedKeysFromDotenvFiles(root: string, mode: string): Set<string> {
  const keys = new Set<string>()
  for (const n of VITE_ENV_FILENAMES(mode)) {
    const p = join(root, n)
    if (!existsSync(p)) continue
    const text = readFileSync(p, "utf-8")
    for (const k of parseAssignmentKeysFromEnvText(text)) {
      keys.add(k)
    }
  }
  return keys
}

export function getAssignedKeysCached(root: string, mode: string): Set<string> {
  const signature = envFilesSignature(root, mode)
  if (assignmentKeysCache?.signature === signature) {
    return assignmentKeysCache.keys
  }
  const keys = collectAssignedKeysFromDotenvFiles(root, mode)
  assignmentKeysCache = { signature, keys }
  return keys
}

export function resetDotenvAssignmentCache(): void {
  assignmentKeysCache = null
}

export function hasAnyDotenvFileInPackage(root: string, mode: string): boolean {
  return VITE_ENV_FILENAMES(mode).some((n) => existsSync(join(root, n)))
}
