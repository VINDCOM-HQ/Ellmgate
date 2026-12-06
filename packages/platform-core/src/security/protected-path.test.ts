import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import fs from "node:fs/promises"
import fsSync from "node:fs"
import path from "node:path"
import {
  UntrustedPathError,
  aclListingGrantsWrite,
  ancestorsOf,
  assertTrustedAncestors,
  inspectTrustedFile,
} from "./protected-path"
import type { ScratchDir } from "../testing/scratch-dir"
import { createTrustedChainScratchDir, removeTrustedChainScratchDir } from "../testing/trusted-chain-scratch"

describe("protected path checks", () => {
  it("lists every folder from the root down to the parent of the file", () => {
    expect(ancestorsOf("/Library/Application Support/ellmgate/ellmgate.json")).toEqual([
      "/",
      "/Library",
      "/Library/Application Support",
      "/Library/Application Support/ellmgate",
    ])
  })

  it("refuses relative or non-normalised paths", () => {
    expect(() => ancestorsOf("relative/ellmgate.json")).toThrow(UntrustedPathError)
    expect(() => ancestorsOf("/etc/../tmp/ellmgate.json")).toThrow(UntrustedPathError)
    expect(() => ancestorsOf("/etc/./ellmgate.json")).toThrow(UntrustedPathError)
  })

  it("treats an allow entry with a write permission as writable", () => {
    const listing = [
      "drwxr-xr-x+ 3 root  wheel  96 Oct 24 10:00 /Library/Application Support/ellmgate",
      " 0: group:everyone allow add_file,add_subdirectory",
    ].join("\n")
    expect(aclListingGrantsWrite(listing)).toBe(true)
  })

  it("ignores deny entries and read-only allow entries", () => {
    const listing = [
      "drwxr-xr-x+ 3 root  wheel  96 Oct 24 10:00 /Library/Application Support/ellmgate",
      " 0: group:everyone deny delete",
      " 1: user:someone allow list,search,readattr",
    ].join("\n")
    expect(aclListingGrantsWrite(listing)).toBe(false)
  })

  it("treats a write grant to a principal whose name contains spaces as writable", () => {
    const listing = [
      "drwxr-xr-x+ 3 root  wheel  96 Oct 24 10:00 /Library/Application Support/ellmgate",
      " 0: group:Domain Users allow add_file",
    ].join("\n")
    expect(aclListingGrantsWrite(listing)).toBe(true)
  })

  it("treats an inherited write grant to a spaced principal as writable", () => {
    const listing = [
      "-rwxr-xr-x+ 1 root  wheel  96 Oct 24 10:00 /Library/Application Support/ellmgate/bin/helper",
      " 0: group:CORP\Mac Admins inherited allow write,append",
    ].join("\n")
    expect(aclListingGrantsWrite(listing)).toBe(true)
  })

  it("ignores deny and read-only entries for spaced principals", () => {
    const listing = [
      "drwxr-xr-x+ 3 root  wheel  96 Oct 24 10:00 /Library/Application Support/ellmgate",
      " 0: group:Domain Users deny delete",
      " 1: user:Jane Q Public inherited allow list,search",
    ].join("\n")
    expect(aclListingGrantsWrite(listing)).toBe(false)
  })

  it("refuses to vouch for a listing with an access control entry it cannot read", () => {
    const listing = [
      "drwxr-xr-x+ 3 root  wheel  96 Oct 24 10:00 /Library/Application Support/ellmgate",
      " 0: group:everyone permit add_file",
    ].join("\n")
    expect(() => aclListingGrantsWrite(listing)).toThrow(UntrustedPathError)
    expect(() => aclListingGrantsWrite(" 3:")).toThrow(UntrustedPathError)
    expect(() => aclListingGrantsWrite(" 12: allow add_file")).toThrow(UntrustedPathError)
  })

  it("refuses to vouch for any path on Windows", () => {
    if (process.platform !== "win32") return
    expect(() => assertTrustedAncestors("/etc/ellmgate/ellmgate.json", { trustedOwnerUid: 0 })).toThrow(
      UntrustedPathError,
    )
  })
})

const posixOnly = process.platform === "win32" ? describe.skip : describe

posixOnly("protected path folder chain", () => {
  let scratch: ScratchDir | undefined
  let root = ""
  const uid = process.getuid?.() ?? 0

  beforeEach(async () => {
    scratch = await createTrustedChainScratchDir("ellmgate-protected-path")
    root = fsSync.realpathSync(scratch.path)
  })

  afterEach(async () => {
    await removeTrustedChainScratchDir(scratch)
    scratch = undefined
  })

  async function placeFile(folder: string): Promise<string> {
    await fs.mkdir(folder, { recursive: true, mode: 0o755 })
    const file = path.join(folder, "helper")
    await fs.writeFile(file, "#!/bin/sh\n", { mode: 0o755 })
    return file
  }

  it("refuses a folder in the chain that is a symbolic link, with a clear reason", async () => {
    const real = path.join(root, "real")
    await placeFile(real)
    const linked = path.join(root, "linked")
    await fs.symlink(real, linked)
    expect(() => assertTrustedAncestors(path.join(linked, "helper"), { trustedOwnerUid: uid })).toThrow(/symbolic link/)
  })

  it("refuses a file that is a symbolic link", async () => {
    const file = await placeFile(path.join(root, "bin"))
    const link = path.join(root, "bin", "link")
    await fs.symlink(file, link)
    expect(() => inspectTrustedFile(link, { trustedOwnerUid: uid })).toThrow(/symbolic link/)
  })

  it("refuses a folder other users can write", async () => {
    const open = path.join(root, "open")
    const file = await placeFile(open)
    await fs.chmod(open, 0o777)
    try {
      expect(() => assertTrustedAncestors(file, { trustedOwnerUid: uid })).toThrow(/writable by group or other users/)
    } finally {
      await fs.chmod(open, 0o755)
    }
  })

  it("refuses a root-owned sticky folder that other users can write, as the Rust walk does", async () => {
    const tmp = fsSync.lstatSync("/tmp")
    if (tmp.uid !== 0 || (tmp.mode & 0o1002) !== 0o1002) return
    expect(() => assertTrustedAncestors("/tmp/ellmgate-helper", { trustedOwnerUid: uid })).toThrow(
      /\/tmp is writable by group or other users/,
    )
  })

  it("refuses a folder owned by someone other than root or the trusted owner", async () => {
    const file = await placeFile(path.join(root, "bin"))
    if (uid === 0) return
    expect(() => assertTrustedAncestors(file, { trustedOwnerUid: uid + 1 })).toThrow(/not owned by a trusted user/)
  })

  it("accepts a chain owned by the trusted owner while development seams are compiled in", async () => {
    const file = await placeFile(path.join(root, "bin"))
    if (process.platform === "darwin") return
    expect(() => inspectTrustedFile(file, { trustedOwnerUid: uid })).not.toThrow()
  })
})
