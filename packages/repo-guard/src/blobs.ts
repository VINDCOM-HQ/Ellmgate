import { git, gitRaw, splitNul } from "./git"

export type TreeEntry = { readonly path: string; readonly sha: string; readonly mode: string }

export type ChangeStatus = "added" | "modified" | "renamed"

export type Change = {
  readonly path: string
  readonly sha: string
  readonly mode: string
  readonly status: ChangeStatus
}

const SKIPPED_MODES: ReadonlySet<string> = new Set(["120000", "160000"])
export const MAX_CONTENT_BYTES = 16 * 1024 * 1024
const BATCH_CHUNK = 1500

export function listIndex(cwd: string): TreeEntry[] {
  return splitNul(git(cwd, ["ls-files", "-s", "-z"])).flatMap((record) => {
    const tab = record.indexOf("\t")
    const [mode = "", sha = "", stage = ""] = record.slice(0, tab).split(" ")
    if (stage !== "0" || SKIPPED_MODES.has(mode)) return []
    return [{ path: record.slice(tab + 1), sha, mode }]
  })
}

export function listTree(cwd: string, rev: string): TreeEntry[] {
  return splitNul(git(cwd, ["ls-tree", "-r", "-z", "--full-tree", rev])).flatMap((record) => {
    const tab = record.indexOf("\t")
    const [mode = "", type = "", sha = ""] = record.slice(0, tab).split(" ")
    if (type !== "blob" || SKIPPED_MODES.has(mode)) return []
    return [{ path: record.slice(tab + 1), sha, mode }]
  })
}

function statusOf(letter: string): ChangeStatus | null {
  if (letter === "A" || letter === "C") return "added"
  if (letter === "M" || letter === "T") return "modified"
  if (letter === "R") return "renamed"
  return null
}

export function parseRawDiff(output: string): Change[] {
  const parts = output.split("\0")
  const changes: Change[] = []
  let index = 0
  while (index < parts.length) {
    const header = parts[index] ?? ""
    if (!header.startsWith(":")) {
      index += 1
      continue
    }
    const [, dstMode = "", , dstSha = "", statusField = ""] = header.slice(1).split(" ")
    const letter = statusField.charAt(0)
    const pathCount = letter === "R" || letter === "C" ? 2 : 1
    const path = parts[index + pathCount] ?? ""
    const status = statusOf(letter)
    if (status !== null && !SKIPPED_MODES.has(dstMode)) changes.push({ path, sha: dstSha, mode: dstMode, status })
    index += 1 + pathCount
  }
  return changes
}

const DIFF_FLAGS = ["--no-ext-diff", "--no-textconv", "--no-color", "-M", "--diff-filter=ACMRT"]

export function stagedChanges(cwd: string): Change[] {
  return parseRawDiff(git(cwd, ["diff", "--cached", "--raw", "-z", "--no-abbrev", ...DIFF_FLAGS]))
}

export function rangeChanges(cwd: string, from: string, to: string): Change[] {
  return parseRawDiff(git(cwd, ["diff", "--raw", "-z", "--no-abbrev", ...DIFF_FLAGS, from, to]))
}

const C_ESCAPES: Readonly<Record<string, number>> = { t: 9, n: 10, r: 13, '"': 34, "\\": 92, a: 7, b: 8, f: 12, v: 11 }

export function unquotePath(raw: string): string {
  if (!raw.startsWith('"') || !raw.endsWith('"')) return raw
  const body = raw.slice(1, -1)
  const bytes: number[] = []
  let index = 0
  while (index < body.length) {
    const char = body[index] ?? ""
    if (char !== "\\") {
      bytes.push(...new TextEncoder().encode(char))
      index += 1
      continue
    }
    const octal = /^[0-7]{3}/.exec(body.slice(index + 1, index + 4))
    if (octal) {
      bytes.push(Number.parseInt(octal[0], 8))
      index += 4
      continue
    }
    bytes.push(C_ESCAPES[body[index + 1] ?? ""] ?? 92)
    index += 2
  }
  return new TextDecoder().decode(new Uint8Array(bytes))
}

export function parseAddedLines(patch: string): Map<string, Set<number>> {
  const result = new Map<string, Set<number>>()
  let current: Set<number> | null = null
  for (const line of patch.split("\n")) {
    if (line.startsWith("+++ ")) {
      const target = line.slice(4).replace(/\t$/, "")
      current = target === "/dev/null" ? null : new Set<number>()
      if (current) result.set(unquotePath(target).replace(/^b\//, ""), current)
      continue
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line)
    if (hunk && current) {
      const start = Number(hunk[1])
      const count = hunk[2] === undefined ? 1 : Number(hunk[2])
      for (let offset = 0; offset < count; offset += 1) current.add(start + offset)
    }
  }
  return result
}

export function stagedAddedLines(cwd: string): Map<string, Set<number>> {
  return parseAddedLines(git(cwd, ["diff", "--cached", "-U0", "--src-prefix=a/", "--dst-prefix=b/", ...DIFF_FLAGS]))
}

export function rangeAddedLines(cwd: string, from: string, to: string): Map<string, Set<number>> {
  return parseAddedLines(git(cwd, ["diff", "-U0", "--src-prefix=a/", "--dst-prefix=b/", ...DIFF_FLAGS, from, to]))
}

export function blobSizes(cwd: string, shas: readonly string[]): Map<string, number> {
  if (shas.length === 0) return new Map()
  const output = git(cwd, ["cat-file", "--batch-check=%(objectname) %(objectsize)"], `${shas.join("\n")}\n`)
  return new Map(
    output
      .split("\n")
      .filter((line) => line.length > 0)
      .map((line) => {
        const [sha = "", size = "0"] = line.split(" ")
        return [sha, Number(size)] as const
      }),
  )
}

function parseBatch(buffer: Buffer): Map<string, Uint8Array> {
  const result = new Map<string, Uint8Array>()
  let offset = 0
  while (offset < buffer.length) {
    const newline = buffer.indexOf(0x0a, offset)
    if (newline === -1) break
    const [sha = "", type = "", size = "0"] = buffer.subarray(offset, newline).toString("utf8").split(" ")
    if (type === "missing") {
      offset = newline + 1
      continue
    }
    const length = Number(size)
    result.set(sha, new Uint8Array(buffer.subarray(newline + 1, newline + 1 + length)))
    offset = newline + 1 + length + 1
  }
  return result
}

export function readBlobs(cwd: string, shas: readonly string[]): Map<string, Uint8Array> {
  const unique = [...new Set(shas)]
  const chunks = Array.from({ length: Math.ceil(unique.length / BATCH_CHUNK) }, (_, index) =>
    unique.slice(index * BATCH_CHUNK, (index + 1) * BATCH_CHUNK),
  )
  return new Map(
    chunks.flatMap((chunk) => {
      const result = gitRaw(cwd, ["cat-file", "--batch"], `${chunk.join("\n")}\n`)
      if (result.status !== 0) throw new Error(`git cat-file failed: ${result.stderr.trim()}`)
      return [...parseBatch(result.stdout).entries()]
    }),
  )
}
