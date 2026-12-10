import { afterEach, describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import {
  BUNDLED_MANIFEST_PATH,
  BUNDLED_PACK_PATH,
  decodePack,
  loadBundledPack,
  parseManifest,
  sha256Hex,
} from "@ellmgate-ai/web-categories/node"
import { createScratchDirSync, removeScratchDirSync, type ScratchDir } from "@vindcom/platform-core/testing/scratch-dir"
import {
  CONSOLE_CATEGORY_DIR_ENV,
  FIXTURE_CATEGORY_HOSTS,
  fixturePack,
  GATEWAY_CATEGORY_PACK_DIR_ENV,
  webCategoryFixtureEnv,
  writeWebCategoryFixture,
} from "./web-category-fixture"

const scratches: ScratchDir[] = []

afterEach(() => {
  for (const scratch of scratches.splice(0)) removeScratchDirSync(scratch)
})

const bundledBytes = new Uint8Array(readFileSync(BUNDLED_PACK_PATH))
const bundledManifest = parseManifest(readFileSync(BUNDLED_MANIFEST_PATH, "utf8"))

describe("web category fixture pack", () => {
  it("names only reserved test hosts, never a registrable public domain", () => {
    for (const host of Object.keys(FIXTURE_CATEGORY_HOSTS)) {
      expect(host.endsWith(".invalid") || host.endsWith(".test") || host.endsWith(".example")).toBe(true)
    }
  })

  it("places the fixture host and its subdomains in the gambling category and nothing else", () => {
    const built = fixturePack(bundledBytes, bundledManifest)
    const pack = decodePack(built.bytes)
    expect(pack.lookup("gambling.fixture.invalid")).toEqual(["gambling"])
    expect(pack.lookup("www.gambling.fixture.invalid")).toEqual(["gambling"])
    expect(pack.lookup("open.fixture.invalid")).toEqual([])
    expect(pack.lookup("blocked.fixture.invalid")).toEqual([])
  })

  it("keeps every bundled entry so real categories still resolve", () => {
    const bundled = decodePack(bundledBytes)
    const built = decodePack(fixturePack(bundledBytes, bundledManifest).bytes)
    expect(built.entryCount).toBe(bundled.entryCount + 1)
    expect(built.categoryIds).toEqual(bundled.categoryIds)
    expect(built.lookup("site.casino")).toEqual(bundled.lookup("site.casino"))
  })

  it("writes a manifest that matches the pack it describes", () => {
    const built = fixturePack(bundledBytes, bundledManifest)
    expect(built.manifest.sha256).toBe(sha256Hex(built.bytes))
    expect(built.manifest.entryCount).toBe(decodePack(built.bytes).entryCount)
    expect(built.manifest.sha256).not.toBe(bundledManifest.sha256)
    expect(parseManifest(JSON.stringify(built.manifest))).toEqual(built.manifest)
  })

  it("refuses a fixture host with a category the pack does not know", () => {
    expect(() => fixturePack(bundledBytes, bundledManifest, { "x.fixture.invalid": ["no-such-category"] })).toThrow(
      "names no category",
    )
  })

  it("writes the folder the console and gateway read and points both at it", async () => {
    const scratch = createScratchDirSync("conformance-web-category-fixture")
    scratches.push(scratch)
    const directory = writeWebCategoryFixture(scratch.path)
    const loaded = await loadBundledPack(
      join(directory, "pack", "categories.pack"),
      join(directory, "pack", "manifest.json"),
    )
    expect(loaded.pack.lookup("gambling.fixture.invalid")).toEqual(["gambling"])
    expect(readFileSync(join(directory, "safety-net.txt"), "utf8").length).toBeGreaterThan(0)
    const env = webCategoryFixtureEnv(scratch.path)
    expect(env.console[CONSOLE_CATEGORY_DIR_ENV]).toBe(directory)
    expect(env.gateway[GATEWAY_CATEGORY_PACK_DIR_ENV]).toBe(join(directory, "pack"))
  })

  it("uses the variable names the console and gateway read", () => {
    const repoRoot = join(import.meta.dir, "..", "..", "..", "..")
    const consoleSource = readFileSync(
      join(repoRoot, "packages", "admin-console", "src", "lib", "server", "web-category-bundle.ts"),
      "utf8",
    )
    const gatewaySource = readFileSync(join(repoRoot, "packages", "gateway", "src", "web", "category_pack.rs"), "utf8")
    expect(consoleSource).toContain(`"${CONSOLE_CATEGORY_DIR_ENV}"`)
    expect(gatewaySource).toContain(`"${GATEWAY_CATEGORY_PACK_DIR_ENV}"`)
  })
})
