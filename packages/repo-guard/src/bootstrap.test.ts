import { afterEach, describe, expect, it } from "bun:test"
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import {
  createScratchDirSync,
  removeScratchDirSync,
  type ScratchDir,
} from "../../platform-core/src/testing/scratch-dir"
import { bootstrapTools, hookTools, installAsset, sha256Bytes } from "./bootstrap"
import { REPO_ROOT } from "./testing/helpers"
import { loadToolsLock, parseToolsLock, toolBinaryPath, type PlatformAsset } from "./tools-lock"

const scratches: ScratchDir[] = []

afterEach(() => {
  for (const scratch of scratches.splice(0)) removeScratchDirSync(scratch)
})

function scratch(): string {
  const dir = createScratchDirSync("repo-guard-bootstrap")
  scratches.push(dir)
  return dir.path
}

function tarCommand(): string {
  const systemTar = join(process.env.SystemRoot ?? "C:/Windows", "System32", "tar.exe")
  return process.platform === "win32" && existsSync(systemTar) ? systemTar : "tar"
}

function archiveWith(member: string, content: string): Uint8Array {
  const dir = scratch()
  writeFileSync(join(dir, member), content)
  const archive = join(dir, "tool.tar.gz")
  const result = spawnSync(tarCommand(), ["-czf", archive, "-C", dir, member])
  if (result.status !== 0) throw new Error("could not build the fixture archive")
  return new Uint8Array(readFileSync(archive))
}

function assetFor(bytes: Uint8Array, binary: string): PlatformAsset {
  return {
    url: "https://github.com/example/tool/releases/download/v1.0.0/tool.tar.gz",
    sha256: sha256Bytes(bytes),
    archive: "tar.gz",
    member: "tool",
    binarySha256: sha256Bytes(new TextEncoder().encode(binary)),
  }
}

describe("tools.lock.json", () => {
  it("validates against its schema and pins gitleaks for the hooks", () => {
    const lock = loadToolsLock(REPO_ROOT)
    expect(hookTools(lock)).toEqual(["gitleaks"])
    expect(Object.values(lock.tools.gitleaks?.platforms ?? {}).every((asset) => asset.binarySha256 !== undefined)).toBe(
      true,
    )
  })

  it("rejects non-GitHub URLs, bad hashes and path traversal", () => {
    const base = JSON.parse(readFileSync(join(REPO_ROOT, "tools.lock.json"), "utf8"))
    const asset = base.tools.gitleaks.platforms["linux-x64"]
    const withAsset = (changes: Record<string, string>) => ({
      ...base,
      tools: {
        ...base.tools,
        gitleaks: { ...base.tools.gitleaks, platforms: { "linux-x64": { ...asset, ...changes } } },
      },
    })
    expect(() => parseToolsLock(withAsset({ url: "http://example.com/x.tar.gz" }))).toThrow()
    expect(() => parseToolsLock(withAsset({ sha256: "abc" }))).toThrow()
    expect(() => parseToolsLock(withAsset({ member: "../gitleaks" }))).toThrow()
  })

  it("keeps local-only tools such as act out of the hook bootstrap", () => {
    const lock = loadToolsLock(REPO_ROOT)
    expect(lock.tools.act?.usedBy).toEqual(["local"])
    expect(Object.values(lock.tools.act?.platforms ?? {}).every((asset) => asset.binarySha256 !== undefined)).toBe(true)
    expect(hookTools(lock)).not.toContain("act")
  })

  it("rejects an unknown usedBy value", () => {
    const base = JSON.parse(readFileSync(join(REPO_ROOT, "tools.lock.json"), "utf8"))
    const changed = { ...base, tools: { ...base.tools, act: { ...base.tools.act, usedBy: ["release"] } } }
    expect(() => parseToolsLock(changed)).toThrow()
  })
})

describe("installAsset", () => {
  it("verifies the download before extracting and installs into the cache", async () => {
    const bytes = archiveWith("tool", "binary-v1")
    const cache = scratch()
    const result = await installAsset(
      "tool",
      "1.0.0",
      "linux-x64",
      assetFor(bytes, "binary-v1"),
      cache,
      async () => bytes,
    )
    expect(result.status).toBe("installed")
    expect(readFileSync(result.path, "utf8")).toBe("binary-v1")
    const again = await installAsset("tool", "1.0.0", "linux-x64", assetFor(bytes, "binary-v1"), cache, async () => {
      throw new Error("must not download again")
    })
    expect(again.status).toBe("cached")
  })

  it("refuses a download whose SHA-256 does not match and writes nothing", async () => {
    const bytes = archiveWith("tool", "binary-v1")
    const cache = scratch()
    const tampered = new Uint8Array([...bytes, 0])
    await expect(
      installAsset("tool", "1.0.0", "linux-x64", assetFor(bytes, "binary-v1"), cache, async () => tampered),
    ).rejects.toThrow("hash mismatch")
    expect(existsSync(join(cache, "tool"))).toBe(false)
  })

  it("refuses an archive whose binary hash does not match", async () => {
    const bytes = archiveWith("tool", "binary-v2")
    const cache = scratch()
    await expect(
      installAsset("tool", "1.0.0", "linux-x64", assetFor(bytes, "binary-v1"), cache, async () => bytes),
    ).rejects.toThrow("binary hash")
  })

  it("installs only into the named cache, never onto PATH", async () => {
    const bytes = archiveWith("tool", "binary-v1")
    const cache = scratch()
    mkdirSync(join(cache, "unrelated"))
    const lock = parseToolsLock({
      schemaVersion: 1,
      tools: {
        tool: {
          version: "1.0.0",
          released: "2026-01-01",
          repository: "https://github.com/example/tool",
          usedBy: ["hooks"],
          platforms: { "linux-x64": assetFor(bytes, "binary-v1") },
        },
      },
    })
    const [result] = await bootstrapTools(lock, {
      cacheRoot: cache,
      tools: ["tool"],
      platform: "linux-x64",
      fetcher: async () => bytes,
    })
    expect(result?.path).toBe(toolBinaryPath(lock, "tool", "linux-x64", cache))
  })
})
