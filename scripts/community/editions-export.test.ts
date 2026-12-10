import { describe, expect, it } from "bun:test"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { createScratchDirSync, removeScratchDirSync } from "../../packages/platform-core/src/testing/scratch-dir"
import { parseEditions } from "./editions"
import {
  communityEditionsManifest,
  exportedEditionsText,
  isReferenceSource,
  referencedEntryIndexes,
  rewriteEditionsForExport,
} from "./editions-export"

const RAW = {
  schemaVersion: 1,
  enterpriseRoot: "ee",
  communityExport: {
    excludePaths: ["ee", ".github/workflows/example-feature-docker.yml", "AGENTS.md"],
    unscannedPaths: ["AGENTS.md"],
  },
  enterprise: [
    { id: "used", path: "ee/used", kind: "npm", npm: "@vindcom/used", crate: null },
    { id: "unused", path: "ee/example-feature", kind: "npm", npm: "@vindcom/example-feature", crate: null },
    { id: "crate", path: "ee/crate-rs", kind: "cargo", npm: null, crate: "example-crate" },
  ],
}

const editions = parseEditions(RAW)

function withTree(files: Record<string, string>, run: (root: string, paths: string[]) => void): void {
  const scratch = createScratchDirSync("editions-export-")
  try {
    for (const [path, text] of Object.entries(files)) {
      const target = join(scratch.path, path)
      mkdirSync(dirname(target), { recursive: true })
      writeFileSync(target, text)
    }
    run(scratch.path, Object.keys(files))
  } finally {
    removeScratchDirSync(scratch)
  }
}

describe("Community editions registry", () => {
  it("keeps only the Enterprise entries a Community file references by npm name, crate or path", () => {
    expect([
      ...referencedEntryIndexes(editions, [
        'import("@vindcom/used/console")',
        "use example_crate",
        "see example-crate",
      ]),
    ]).toEqual([0, 2])
    expect([...referencedEntryIndexes(editions, ["nothing here"])]).toEqual([])
    expect([...referencedEntryIndexes(editions, ["use example_crate::Thing;"])]).toEqual([2])
  })

  it("drops exclude paths the Community tree does not hold and keeps the Enterprise root", () => {
    const manifest = communityEditionsManifest(RAW, editions, new Set([0]), () => false)
    expect(manifest.communityExport).toEqual({ excludePaths: ["ee"], unscannedPaths: [] })
    expect(manifest.enterprise).toEqual([RAW.enterprise[0]])
    expect(manifest.schemaVersion).toBe(1)
    expect(parseEditions(manifest).enterprise.map((entry) => entry.id)).toEqual(["used"])
  })

  it("never counts the registry itself or the regenerated lockfile as a reference", () => {
    expect(isReferenceSource("editions.json")).toBe(false)
    expect(isReferenceSource("bun.lock")).toBe(false)
    expect(isReferenceSource("packages/a/src/index.ts")).toBe(true)
  })

  it("rewrites the exported registry from the exported files", () => {
    const original = `${JSON.stringify(RAW, null, 2)}\n`
    withTree(
      {
        "editions.json": original,
        "bun.lock": '"@vindcom/example-feature": ["@vindcom/example-feature@workspace:ee/example-feature"]',
        "packages/a/src/loader.ts": 'await import("@vindcom/used")\n',
      },
      (root, files) => {
        expect(rewriteEditionsForExport(root, files, editions)).toBe(true)
        const written = readFileSync(join(root, "editions.json"), "utf8")
        expect(written.endsWith("\n")).toBe(true)
        expect(written).not.toContain("example-feature")
        expect(rewriteEditionsForExport(root, files, editions)).toBe(false)
      },
    )
  })

  it("reads references through the given view, as the export sees stripped manifests", () => {
    withTree({ "package.json": '{"dependencies":{"@vindcom/example-feature":"workspace:*"}}' }, (root, files) => {
      const asWritten = JSON.parse(exportedEditionsText(root, files, editions, JSON.stringify(RAW)))
      expect(asWritten.enterprise.map((entry: { id: string }) => entry.id)).toEqual(["unused"])
      const stripped = JSON.parse(exportedEditionsText(root, files, editions, JSON.stringify(RAW), () => "{}"))
      expect(stripped.enterprise).toEqual([])
    })
  })
})
