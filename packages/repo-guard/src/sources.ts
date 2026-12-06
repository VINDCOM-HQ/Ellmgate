import {
  blobSizes,
  listIndex,
  listTree,
  MAX_CONTENT_BYTES,
  rangeAddedLines,
  rangeChanges,
  readBlobs,
  stagedAddedLines,
  stagedChanges,
  type Change,
  type TreeEntry,
} from "./blobs"
import { isExcluded, parseEditions, type Editions } from "../../../scripts/community/editions"
import { isUnderMarkedDirectory, markedDirectories } from "../../../scripts/community/exclude-marker"
import type { FileStatus, ScanFile } from "./types"

export type ScanSet = {
  readonly files: readonly ScanFile[]
  readonly editions: Editions | null
  readonly isCommunity: (path: string) => boolean
}

type Target = {
  readonly path: string
  readonly sha: string
  readonly status: FileStatus
  readonly addedLines: ReadonlySet<number> | null
}

const EDITIONS_FILE = "editions.json"

function readEditions(cwd: string, entries: readonly TreeEntry[]): Editions | null {
  const entry = entries.find((candidate) => candidate.path === EDITIONS_FILE)
  if (!entry) return null
  const bytes = readBlobs(cwd, [entry.sha]).get(entry.sha)
  if (!bytes) return null
  return parseEditions(JSON.parse(new TextDecoder().decode(bytes)))
}

export function communityPredicate(
  entries: readonly TreeEntry[],
  editions: Editions | null,
): (path: string) => boolean {
  const marked = markedDirectories(entries.map((entry) => entry.path))
  const excluded = editions?.excludePaths ?? []
  return (path) => !isExcluded(path, excluded) && !isUnderMarkedDirectory(path, marked)
}

export function loadScanFiles(
  cwd: string,
  targets: readonly Target[],
  isCommunity: (path: string) => boolean,
): ScanFile[] {
  const sizes = blobSizes(
    cwd,
    targets.map((target) => target.sha),
  )
  const readable = targets.filter((target) => (sizes.get(target.sha) ?? 0) <= MAX_CONTENT_BYTES)
  const blobs = readBlobs(
    cwd,
    readable.map((target) => target.sha),
  )
  return targets.map((target) => {
    const bytes = blobs.get(target.sha)
    return {
      path: target.path,
      bytes: bytes ?? new Uint8Array(0),
      size: sizes.get(target.sha) ?? bytes?.length ?? 0,
      truncated: bytes === undefined,
      status: target.status,
      addedLines: target.addedLines,
      community: isCommunity(target.path),
    }
  })
}

function changeTargets(changes: readonly Change[], added: ReadonlyMap<string, ReadonlySet<number>>): Target[] {
  return changes.map((change) => ({
    path: change.path,
    sha: change.sha,
    status: change.status,
    addedLines: added.get(change.path) ?? new Set<number>(),
  }))
}

export function stagedScanSet(cwd: string): ScanSet {
  const entries = listIndex(cwd)
  const editions = readEditions(cwd, entries)
  const isCommunity = communityPredicate(entries, editions)
  const targets = changeTargets(stagedChanges(cwd), stagedAddedLines(cwd))
  return { files: loadScanFiles(cwd, targets, isCommunity), editions, isCommunity }
}

export function rangeScanSet(cwd: string, from: string, to: string): ScanSet {
  const entries = listTree(cwd, to)
  const editions = readEditions(cwd, entries)
  const isCommunity = communityPredicate(entries, editions)
  const targets = changeTargets(rangeChanges(cwd, from, to), rangeAddedLines(cwd, from, to))
  return { files: loadScanFiles(cwd, targets, isCommunity), editions, isCommunity }
}

export const INDEX_REV = ":index"

export type TreeView = { readonly entries: readonly TreeEntry[]; readonly isCommunity: (path: string) => boolean }

export function treeView(cwd: string, rev: string): TreeView {
  const entries = rev === INDEX_REV ? listIndex(cwd) : listTree(cwd, rev)
  return { entries, isCommunity: communityPredicate(entries, readEditions(cwd, entries)) }
}

export function treeScanSet(cwd: string, rev: string): ScanSet {
  const entries = rev === INDEX_REV ? listIndex(cwd) : listTree(cwd, rev)
  const editions = readEditions(cwd, entries)
  const isCommunity = communityPredicate(entries, editions)
  const targets = entries.map((entry) => ({
    path: entry.path,
    sha: entry.sha,
    status: "existing" as const,
    addedLines: null,
  }))
  return { files: loadScanFiles(cwd, targets, isCommunity), editions, isCommunity }
}
