import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs"
import { join, relative, sep } from "node:path"

const DOCUMENT_FIELDS: ReadonlySet<string> = new Set([
  "v",
  "enrollmentId",
  "deploymentId",
  "consoleUrl",
  "source",
  "enrolledAt",
  "keyName",
  "provider",
  "makThumbprint",
  "createdAt",
  "state",
])
const MAX_DOCUMENT_BYTES = 64 * 1024

export type SnapshotEntry = {
  readonly root: string
  readonly path: string
  readonly kind: "file" | "dir" | "missing" | "other"
  readonly size: number | null
  readonly mode: string | null
  readonly document: Readonly<Record<string, unknown>> | "<unreadable>" | null
}

export type SnapshotRoot = { readonly label: string; readonly path: string; readonly documents: boolean }

function redact(value: unknown): Readonly<Record<string, unknown>> | "<unreadable>" {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return "<unreadable>"
  return Object.fromEntries(
    Object.entries(value).map(([key, field]) => [
      key,
      DOCUMENT_FIELDS.has(key) && (typeof field !== "object" || field === null) ? field : "<present>",
    ]),
  )
}

function readDocument(path: string, size: number): SnapshotEntry["document"] {
  if (size > MAX_DOCUMENT_BYTES) return "<unreadable>"
  try {
    return redact(JSON.parse(readFileSync(path, "utf8")))
  } catch {
    return "<unreadable>"
  }
}

function modeOf(mode: number): string | null {
  return process.platform === "win32" ? null : (mode & 0o7777).toString(8).padStart(4, "0")
}

function walk(root: SnapshotRoot, directory: string, entries: SnapshotEntry[]): void {
  let names: string[]
  try {
    names = readdirSync(directory).sort()
  } catch {
    entries.push({
      root: root.label,
      path: relative(root.path, directory).split(sep).join("/") || ".",
      kind: "other",
      size: null,
      mode: null,
      document: "<unreadable>",
    })
    return
  }
  for (const name of names) {
    const full = join(directory, name)
    const path = relative(root.path, full).split(sep).join("/")
    const stat = lstatSync(full)
    if (stat.isDirectory()) {
      entries.push({ root: root.label, path, kind: "dir", size: null, mode: modeOf(stat.mode), document: null })
      walk(root, full, entries)
    } else if (stat.isFile()) {
      const document = root.documents && name.endsWith(".json") ? readDocument(full, stat.size) : null
      entries.push({ root: root.label, path, kind: "file", size: stat.size, mode: modeOf(stat.mode), document })
    } else {
      entries.push({ root: root.label, path, kind: "other", size: null, mode: modeOf(stat.mode), document: null })
    }
  }
}

export namespace Snapshot {
  export function capture(roots: readonly SnapshotRoot[]): SnapshotEntry[] {
    const entries: SnapshotEntry[] = []
    for (const root of roots) {
      if (!existsSync(root.path)) {
        entries.push({ root: root.label, path: ".", kind: "missing", size: null, mode: null, document: null })
        continue
      }
      walk(root, root.path, entries)
    }
    return entries
  }

  export function names(entries: readonly SnapshotEntry[], label: string): string[] {
    return entries.filter((entry) => entry.root === label && entry.kind === "file").map((entry) => entry.path)
  }
}
