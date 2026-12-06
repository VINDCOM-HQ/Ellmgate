import fsSync from "node:fs"
import path from "node:path"
import { spawnSync } from "node:child_process"
import { runtimeSeamsCompiled } from "./runtime-seams"

const ROOT_UID = 0
const GROUP_OR_OTHER_WRITE = 0o022
const LS_PATH = "/bin/ls"
const WRITE_PERMISSIONS = new Set([
  "write",
  "append",
  "add_file",
  "add_subdirectory",
  "delete",
  "delete_child",
  "writeattr",
  "writeextattr",
  "writesecurity",
  "chown",
])
const ACL_ENTRY = /^\s*\d+:\s+(.+?)\s+(?:inherited\s+)?(allow|deny)\s+(\S+)/
const ACL_ENTRY_START = /^\s*\d+:/

export class UntrustedPathError extends Error {}

export type TrustedChainOptions = {
  readonly trustedOwnerUid: number
}

function entryGrantsWrite(line: string): boolean {
  const match = ACL_ENTRY.exec(line)
  if (!match) throw new UntrustedPathError(`unrecognised access control entry: ${line.trim()}`)
  if (match[2] !== "allow") return false
  return (match[3] ?? "").split(",").some((permission) => WRITE_PERMISSIONS.has(permission))
}

export function aclListingGrantsWrite(listing: string): boolean {
  const entries = listing.split("\n").filter((line) => ACL_ENTRY_START.test(line))
  return entries.map(entryGrantsWrite).some(Boolean)
}

function rejectWritableAcl(target: string): void {
  if (process.platform !== "darwin") return
  const listing = spawnSync(LS_PATH, ["-lde", "--", target], { encoding: "utf-8", timeout: 5_000 })
  if (listing.error || listing.status !== 0) {
    throw new UntrustedPathError(`could not read the access control entries of ${target}`)
  }
  if (aclListingGrantsWrite(listing.stdout)) {
    throw new UntrustedPathError(`${target} is writable through an access control entry`)
  }
}

function trustedFolderOwner(uid: number, options: TrustedChainOptions): boolean {
  return uid === ROOT_UID || (runtimeSeamsCompiled() && uid === options.trustedOwnerUid)
}

function checkDirectory(target: string, options: TrustedChainOptions): void {
  const stat = fsSync.lstatSync(target)
  if (stat.isSymbolicLink()) throw new UntrustedPathError(`${target} is a symbolic link`)
  if (!stat.isDirectory()) throw new UntrustedPathError(`${target} is not a directory`)
  if (!trustedFolderOwner(stat.uid, options)) {
    throw new UntrustedPathError(`${target} is not owned by a trusted user`)
  }
  if ((stat.mode & GROUP_OR_OTHER_WRITE) !== 0) {
    throw new UntrustedPathError(`${target} is writable by group or other users`)
  }
  rejectWritableAcl(target)
}

export function ancestorsOf(target: string): string[] {
  if (!path.posix.isAbsolute(target) || target.split("/").some((part) => part === "." || part === "..")) {
    throw new UntrustedPathError(`${target} is not a normalised absolute path`)
  }
  const parts = target.split("/").filter((part) => part.length > 0)
  return parts
    .slice(0, -1)
    .reduce<string[]>((chain, part) => [...chain, path.posix.join(chain.at(-1) ?? "/", part)], ["/"])
}

export function assertTrustedAncestors(target: string, options: TrustedChainOptions): void {
  if (process.platform === "win32") throw new UntrustedPathError("trusted path checks are unavailable on Windows")
  for (const directory of ancestorsOf(target)) checkDirectory(directory, options)
}

export type TrustedFile = {
  readonly stat: fsSync.BigIntStats
}

function openNoFollow(target: string): number {
  try {
    return fsSync.openSync(
      target,
      fsSync.constants.O_RDONLY | fsSync.constants.O_NOFOLLOW | fsSync.constants.O_NONBLOCK,
    )
  } catch (error) {
    const code = error instanceof Error && "code" in error ? error.code : undefined
    if (code === "ELOOP") throw new UntrustedPathError(`${target} is a symbolic link`)
    throw error
  }
}

function checkFile(target: string, stat: fsSync.BigIntStats, options: TrustedChainOptions): void {
  if (!stat.isFile()) throw new UntrustedPathError(`${target} is not a regular file`)
  if (Number(stat.uid) !== options.trustedOwnerUid) {
    throw new UntrustedPathError(`${target} is not owned by the trusted owner (uid ${options.trustedOwnerUid})`)
  }
  if ((Number(stat.mode) & GROUP_OR_OTHER_WRITE) !== 0) {
    throw new UntrustedPathError(`${target} is writable by group or other users`)
  }
  rejectWritableAcl(target)
}

export function inspectTrustedFile(target: string, options: TrustedChainOptions): TrustedFile {
  assertTrustedAncestors(target, options)
  const fd = openNoFollow(target)
  try {
    const stat = fsSync.fstatSync(fd, { bigint: true })
    checkFile(target, stat, options)
    return { stat }
  } finally {
    fsSync.closeSync(fd)
  }
}
