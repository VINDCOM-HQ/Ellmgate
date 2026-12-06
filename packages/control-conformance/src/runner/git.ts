import { createHash } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { run } from "../stack/processes"

function lines(output: string): string[] {
  return output
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
}

export function stagedPaths(repoRoot: string): string[] {
  const result = run(["git", "diff", "--cached", "--name-only", "--diff-filter=ACMRD"], repoRoot)
  if (!result.ok) throw new Error("git diff --cached failed")
  return lines(result.output)
}

export function changedSince(repoRoot: string, base: string): string[] {
  const result = run(["git", "diff", "--name-only", "--end-of-options", `${base}...HEAD`], repoRoot)
  if (!result.ok) throw new Error(`git diff against ${base} failed`)
  return lines(result.output)
}

export function workingTreeFiles(repoRoot: string): string[] {
  const result = run(["git", "ls-files", "--cached", "--others", "--exclude-standard"], repoRoot)
  if (!result.ok) throw new Error("git ls-files failed")
  return [...new Set(lines(result.output))]
}

export function contentHash(repoRoot: string, path: string): string {
  const absolute = join(repoRoot, path)
  if (!existsSync(absolute)) return "deleted"
  return createHash("sha256").update(readFileSync(absolute)).digest("hex")
}
