import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { listPinnedAssets, resolvePinnedTool, sha256Hex, verifyDigest, type PinnedAsset } from "./pinned-tool.ts"

const DIGEST = "8aca8db96f1b94770f1b0d72b6dddcb1ebb8123cb3712530b08cc387b349a3d8"

function lockWith(asset: Record<string, unknown>, version: unknown = "1.7.12"): unknown {
  return { schemaVersion: 1, tools: { actionlint: { version, platforms: { "linux-x64": asset } } } }
}

const VALID_ASSET: PinnedAsset = {
  url: "https://github.com/rhysd/actionlint/releases/download/v1.7.12/actionlint_1.7.12_linux_amd64.tar.gz",
  sha256: DIGEST,
  archive: "tar.gz",
  member: "actionlint",
}

const resolve = (asset: Record<string, unknown>) => () => resolvePinnedTool(lockWith(asset), "actionlint", "linux-x64")

describe("resolvePinnedTool", () => {
  it("returns the pinned asset for a platform", () => {
    expect(resolvePinnedTool(lockWith(VALID_ASSET), "actionlint", "linux-x64")).toEqual({
      name: "actionlint",
      version: "1.7.12",
      asset: VALID_ASSET,
    })
  })

  it("keeps the extracted binary digest when the lock records one", () => {
    const asset = { ...VALID_ASSET, archive: "none", member: "osv-scanner", binarySha256: DIGEST }
    expect(resolvePinnedTool(lockWith(asset), "actionlint", "linux-x64").asset.binarySha256).toBe(DIGEST)
  })

  it("rejects a missing tool, platform or lock shape", () => {
    expect(() => resolvePinnedTool({}, "actionlint", "linux-x64")).toThrow("no tools object")
    expect(() => resolvePinnedTool(lockWith(VALID_ASSET), "zizmor", "linux-x64")).toThrow("no entry for zizmor")
    expect(() => resolvePinnedTool(lockWith(VALID_ASSET), "actionlint", "darwin-arm64")).toThrow("no darwin-arm64")
  })

  it("rejects a malformed digest, version, archive kind or URL", () => {
    expect(resolve({ ...VALID_ASSET, sha256: "abc" })).toThrow("sha256")
    expect(resolve({ ...VALID_ASSET, binarySha256: "abc" })).toThrow("binarySha256")
    expect(() => resolvePinnedTool(lockWith(VALID_ASSET, "latest"), "actionlint", "linux-x64")).toThrow("version")
    expect(resolve({ ...VALID_ASSET, archive: "7z" })).toThrow("tar.gz, zip or none")
    expect(resolve({ ...VALID_ASSET, url: "http://example.com/a.tar.gz" })).toThrow("url")
    expect(resolve({ ...VALID_ASSET, url: "https://user:pw@example.com/a" })).toThrow("plain https URL")
  })

  it("rejects an archive member that is missing or traverses directories", () => {
    const { member: _member, ...withoutMember } = VALID_ASSET
    expect(resolve(withoutMember)).toThrow("member")
    expect(resolve({ ...VALID_ASSET, member: "../bin/sh" })).toThrow("member")
    expect(resolve({ ...VALID_ASSET, member: "a/../b" })).toThrow("traverse")
  })

  it("rejects tool and platform names that are not plain identifiers", () => {
    expect(() => resolvePinnedTool(lockWith(VALID_ASSET), "../actionlint", "linux-x64")).toThrow("tool name")
    expect(() => resolvePinnedTool(lockWith(VALID_ASSET), "actionlint", "linux x64")).toThrow("platform")
  })
})

describe("listPinnedAssets", () => {
  it("lists every tool and platform pair", () => {
    const lock = {
      tools: {
        actionlint: { version: "1.7.12", platforms: { "linux-x64": VALID_ASSET, "darwin-arm64": VALID_ASSET } },
        zizmor: { version: "1.31.1", platforms: { "linux-x64": VALID_ASSET } },
      },
    }
    expect(listPinnedAssets(lock)).toEqual([
      ["actionlint", "linux-x64"],
      ["actionlint", "darwin-arm64"],
      ["zizmor", "linux-x64"],
    ])
  })
})

describe("the committed tools.lock.json", () => {
  const lock: unknown = JSON.parse(readFileSync(join(import.meta.dir, "..", "..", "..", "tools.lock.json"), "utf8"))

  it("resolves every tool the workflows install on linux-x64", () => {
    for (const tool of ["actionlint", "zizmor", "osv-scanner", "cargo-deny", "syft"]) {
      expect(resolvePinnedTool(lock, tool, "linux-x64").name).toBe(tool)
    }
  })

  it("parses every listed asset", () => {
    for (const [name, platform] of listPinnedAssets(lock)) {
      expect(() => resolvePinnedTool(lock, name, platform)).not.toThrow()
    }
  })
})

describe("verifyDigest", () => {
  const bytes = new TextEncoder().encode("pinned")

  it("passes on a matching digest", () => {
    expect(() => verifyDigest(bytes, sha256Hex(bytes))).not.toThrow()
  })

  it("fails closed on a mismatch", () => {
    expect(() => verifyDigest(bytes, DIGEST)).toThrow("sha256 mismatch")
  })
})
