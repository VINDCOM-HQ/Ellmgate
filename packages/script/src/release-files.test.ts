import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { mkdir, unlink, writeFile } from "node:fs/promises"
import path from "node:path"
import { createScratchDir, removeScratchDir, type ScratchDir } from "@vindcom/platform-core/testing/scratch-dir"
import { enterpriseManifestsPath, readManifestList, readVersionFile } from "./release-files"

const VALID = {
  product: "0.1.0",
  channel: "dev",
  api: { version: 1, revision: 1 },
  clientApi: { min: 1, max: 1 },
  provisioningFormat: 2,
}

let dir: ScratchDir | undefined
let scratch = ""

beforeEach(async () => {
  dir = await createScratchDir("ellmgate-release-files")
  scratch = dir.path
  await mkdir(path.join(scratch, "release"))
})

afterEach(async () => {
  await removeScratchDir(dir)
  dir = undefined
})

async function put(name: string, value: unknown): Promise<void> {
  await writeFile(path.join(scratch, "release", name), JSON.stringify(value))
}

describe("readVersionFile", () => {
  it("reads the repository release file", async () => {
    const file = await readVersionFile()
    expect(file.api.version).toBeGreaterThanOrEqual(1)
  })

  it("parses a valid file and names the bad field otherwise", async () => {
    await put("version.json", VALID)
    expect(await readVersionFile(scratch)).toEqual({ ...VALID, channel: "dev" })
    await put("version.json", { ...VALID, product: "1.1" })
    expect(readVersionFile(scratch)).rejects.toThrow("product")
  })

  it("reports a missing file", async () => {
    expect(readVersionFile(scratch)).rejects.toThrow("release/version.json is missing")
  })
})

describe("readManifestList", () => {
  it("reads the repository manifest list", async () => {
    const list = await readManifestList()
    expect(list.manifests.map((entry) => entry.path)).toContain("packages/desktop/package.json")
  })

  it("rejects paths that are not package.json files", async () => {
    await put("manifests.json", { manifests: [{ path: "Cargo.toml", artefact: "x" }] })
    expect(readManifestList(scratch)).rejects.toThrow("release/manifests.json is invalid")
  })
})

describe("readManifestList with an Enterprise list", () => {
  const community = { manifests: [{ path: "packages/desktop/package.json", artefact: "Desktop" }] }
  const enterprise = { manifests: [{ path: "corp/bots/slack/package.json", artefact: "Slack" }] }

  async function putEnterprise(value: unknown): Promise<void> {
    await mkdir(path.join(scratch, "corp", "release"), { recursive: true })
    await writeFile(path.join(scratch, "corp", "release", "manifests.ee.json"), JSON.stringify(value))
  }

  async function putEditions(): Promise<void> {
    await writeFile(path.join(scratch, "editions.json"), JSON.stringify({ enterpriseRoot: "corp" }))
  }

  it("reads only the Community list when the tree has no editions file or no Enterprise list", async () => {
    await put("manifests.json", community)
    await putEnterprise(enterprise)
    expect(await readManifestList(scratch)).toEqual(community)
    await rmEnterpriseList()
    await putEditions()
    expect(await enterpriseManifestsPath(scratch)).toBeUndefined()
    expect(await readManifestList(scratch)).toEqual(community)
  })

  it("appends the Enterprise list found under the editions enterprise root", async () => {
    await put("manifests.json", community)
    await putEditions()
    await putEnterprise(enterprise)
    expect(await enterpriseManifestsPath(scratch)).toBe("corp/release/manifests.ee.json")
    expect(await readManifestList(scratch)).toEqual({ manifests: [...community.manifests, ...enterprise.manifests] })
  })

  it("rejects a path listed in both lists", async () => {
    await put("manifests.json", community)
    await putEditions()
    await putEnterprise(community)
    expect(readManifestList(scratch)).rejects.toThrow("manifest paths must be unique")
  })

  it("rejects an editions file whose enterprise root is not a plain directory name", async () => {
    await put("manifests.json", community)
    await writeFile(path.join(scratch, "editions.json"), JSON.stringify({ enterpriseRoot: "../x" }))
    expect(readManifestList(scratch)).rejects.toThrow("editions.json is invalid")
  })

  async function rmEnterpriseList(): Promise<void> {
    await unlink(path.join(scratch, "corp", "release", "manifests.ee.json"))
  }
})
