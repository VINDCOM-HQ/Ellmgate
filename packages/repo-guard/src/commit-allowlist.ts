import { parseAllowlistTexts, type AllowEntry } from "./allowlist"
import { git, gitRaw, splitNul } from "./git"

export type AllowlistSource = { readonly dir: string; readonly label: string }

function treeDir(dir: string): string {
  return dir.replaceAll("\\", "/").replace(/^\.\//, "").replace(/\/+$/, "")
}

function jsonPathsAt(root: string, commit: string, dir: string): string[] {
  const listed = gitRaw(root, ["ls-tree", "-z", "--name-only", commit, "--", `${dir}/`])
  if (listed.status !== 0)
    throw new Error(`git ls-tree failed for ${dir} at ${commit.slice(0, 12)}: ${listed.stderr.trim()}`)
  return splitNul(listed.stdout.toString("utf8")).filter(
    (path) => path.endsWith(".json") && path.lastIndexOf("/") === dir.length,
  )
}

function entriesAt(root: string, commit: string, source: AllowlistSource): AllowEntry[] {
  const dir = treeDir(source.dir)
  const files = jsonPathsAt(root, commit, dir).map((path) => ({
    name: path.slice(dir.length + 1),
    text: git(root, ["show", `${commit}:${path}`]),
  }))
  return parseAllowlistTexts(files, source.label)
}

export function allowEntriesAt(root: string, commit: string, sources: readonly AllowlistSource[]): AllowEntry[] {
  return sources.flatMap((source) => entriesAt(root, commit, source))
}
