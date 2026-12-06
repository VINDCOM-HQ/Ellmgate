import { afterEach, describe, expect, it } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"
import {
  SHARED_SSE_SPECIFIER,
  publishManifest,
  rewriteSharedSseImports,
  sharedSseImporters,
  vendorSharedSse,
  vendoredSseSpecifier,
} from "./package-dist.js"

const PACKAGE_DIR = path.join(import.meta.dir, "..")
const REPO_ROOT = path.join(PACKAGE_DIR, "../../..")
const SHARED_SSE_SOURCE = path.join(REPO_ROOT, "packages/util/src/sse.ts")
const scratchDirs: string[] = []

function scratch(): string {
  const root = mkdtempSync(path.join(tmpdir(), "sdk-package-dist-"))
  scratchDirs.push(root)
  return root
}

function readJson(file: string): unknown {
  return JSON.parse(readFileSync(file, "utf8"))
}

afterEach(() => {
  for (const dir of scratchDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("vendoredSseSpecifier", () => {
  it("points each emitted file at the vendored parser by a relative path", () => {
    const out = path.join(tmpdir(), "dist")
    expect(vendoredSseSpecifier(out, path.join(out, "engine-event-stream.js"))).toBe("./vendor/sse.js")
    expect(vendoredSseSpecifier(out, path.join(out, "generated", "client", "client.gen.js"))).toBe(
      "../../vendor/sse.js",
    )
  })
})

describe("rewriteSharedSseImports", () => {
  it("replaces every import of the shared parser and leaves other imports alone", () => {
    const source = [
      `import { parseSse } from "${SHARED_SSE_SPECIFIER}"`,
      `export type { SseMessage } from '${SHARED_SSE_SPECIFIER}'`,
      `import { z } from "zod"`,
    ].join("\n")
    expect(rewriteSharedSseImports(source, "./vendor/sse.js")).toBe(
      [
        `import { parseSse } from "./vendor/sse.js"`,
        `export type { SseMessage } from './vendor/sse.js'`,
        `import { z } from "zod"`,
      ].join("\n"),
    )
  })
})

describe("publishManifest", () => {
  const root = { catalog: { zod: "4.6.7" } }

  it("publishes the built files with zod pinned and without the private util package", () => {
    const manifest = publishManifest(readJson(path.join(PACKAGE_DIR, "package.json")), root, ["@ellmgate-ai/util"])
    expect(manifest.dependencies).toEqual({ zod: "4.6.7" })
    expect(JSON.stringify(manifest)).not.toContain("@ellmgate-ai/util")
    expect(JSON.stringify(manifest)).not.toContain("workspace:")
    expect(JSON.stringify(manifest)).not.toContain("catalog:")
    expect(manifest.exports["."]).toEqual({ types: "./engine-api.d.ts", default: "./engine-api.js" })
    expect(manifest.exports["./engine-http"]).toEqual({ types: "./engine-http.d.ts", default: "./engine-http.js" })
    expect(Object.values(manifest.exports).every((entry) => !entry.default.includes("/src/"))).toBe(true)
  })

  it("refuses to publish a dependency on another workspace package", () => {
    const workspace = {
      ...(readJson(path.join(PACKAGE_DIR, "package.json")) as Record<string, unknown>),
      dependencies: { "@vindcom/platform-core": "workspace:*", zod: "catalog:" },
    }
    expect(() => publishManifest(workspace, root, ["@ellmgate-ai/util"])).toThrow(/workspace package/)
  })

  it("refuses a catalog dependency the root does not pin", () => {
    expect(() =>
      publishManifest(readJson(path.join(PACKAGE_DIR, "package.json")), { catalog: {} }, ["@ellmgate-ai/util"]),
    ).toThrow(/catalog version/)
  })
})

describe("vendorSharedSse", () => {
  it("compiles the shared parser into the build and leaves no import of the private package", async () => {
    const out = scratch()
    mkdirSync(path.join(out, "generated", "client"), { recursive: true })
    writeFileSync(
      path.join(out, "engine-event-stream.js"),
      `export { SSE_CONTENT_TYPE } from "${SHARED_SSE_SPECIFIER}"\n`,
    )
    writeFileSync(
      path.join(out, "engine-event-stream.d.ts"),
      `export type { SseMessage } from "${SHARED_SSE_SPECIFIER}"\n`,
    )
    writeFileSync(
      path.join(out, "generated", "client", "client.gen.js"),
      `export { SSE_DEFAULT_EVENT } from "${SHARED_SSE_SPECIFIER}"\n`,
    )
    await vendorSharedSse(out, SHARED_SSE_SOURCE)
    expect(existsSync(path.join(out, "vendor", "sse.js"))).toBe(true)
    expect(existsSync(path.join(out, "vendor", "sse.d.ts"))).toBe(true)
    expect(sharedSseImporters(out)).toEqual([])
    const stream = await import(pathToFileURL(path.join(out, "engine-event-stream.js")).href)
    expect(stream.SSE_CONTENT_TYPE).toBe("text/event-stream")
    const client = await import(pathToFileURL(path.join(out, "generated", "client", "client.gen.js")).href)
    expect(client.SSE_DEFAULT_EVENT).toBe("message")
  }, 120_000)
})
