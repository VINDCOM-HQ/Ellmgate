import { afterEach, describe, expect, it } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { GENERATED_SSE_RUNTIME, SHARED_SSE_RUNTIME_IMPORT, useSharedSseRuntime } from "./codegen-sse.js"

const GENERATED_DIR = path.join(import.meta.dir, "../src/generated")
const scratchDirs: string[] = []

function generatedFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name)
    return entry.isDirectory() ? generatedFiles(full) : [full]
  })
}

function scratchBundle(files: Readonly<Record<string, string>>): string {
  const root = mkdtempSync(path.join(tmpdir(), "sdk-codegen-sse-"))
  scratchDirs.push(root)
  for (const [relative, text] of Object.entries(files)) {
    const target = path.join(root, relative)
    mkdirSync(path.dirname(target), { recursive: true })
    writeFileSync(target, text)
  }
  return root
}

afterEach(() => {
  for (const dir of scratchDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("generated SDK SSE runtime", () => {
  it("ships no SSE runtime of its own", () => {
    expect(existsSync(path.join(GENERATED_DIR, GENERATED_SSE_RUNTIME))).toBe(false)
    const offenders = generatedFiles(GENERATED_DIR).filter((file) =>
      readFileSync(file, "utf8").includes("serverSentEvents.gen"),
    )
    expect(offenders).toEqual([])
  })

  it("streams through the SDK engine event stream built on the shared parser", () => {
    const client = readFileSync(path.join(GENERATED_DIR, "client/client.gen.ts"), "utf8")
    const types = readFileSync(path.join(GENERATED_DIR, "client/types.gen.ts"), "utf8")
    expect(client).toContain(`import { createSseClient } from "${SHARED_SSE_RUNTIME_IMPORT}"`)
    expect(types).toContain(`from "${SHARED_SSE_RUNTIME_IMPORT}"`)
    const runtime = readFileSync(path.join(import.meta.dir, "../src/engine-event-stream.ts"), "utf8")
    expect(runtime).toContain(`from "@ellmgate-ai/util/sse"`)
  })
})

describe("useSharedSseRuntime", () => {
  const bundle = {
    [GENERATED_SSE_RUNTIME]: "export function createSseClient() {}\n",
    "client/client.gen.ts": 'import { createSseClient } from "../core/serverSentEvents.gen.js"\n',
    "client/types.gen.ts": "import type { ServerSentEventsOptions } from '../core/serverSentEvents.gen.js';\n",
    "core/types.gen.ts": "export type Config = {}\n",
  }

  it("deletes the generated runtime and points its importers at the SDK stream", async () => {
    const root = scratchBundle(bundle)
    await useSharedSseRuntime(root)
    expect(existsSync(path.join(root, GENERATED_SSE_RUNTIME))).toBe(false)
    expect(readFileSync(path.join(root, "client/client.gen.ts"), "utf8")).toBe(
      `import { createSseClient } from "${SHARED_SSE_RUNTIME_IMPORT}"\n`,
    )
    expect(readFileSync(path.join(root, "client/types.gen.ts"), "utf8")).toBe(
      `import type { ServerSentEventsOptions } from "${SHARED_SSE_RUNTIME_IMPORT}";\n`,
    )
    expect(readFileSync(path.join(root, "core/types.gen.ts"), "utf8")).toBe("export type Config = {}\n")
  })

  it("fails when the generator no longer emits the runtime it replaces", async () => {
    const { [GENERATED_SSE_RUNTIME]: _runtime, ...rest } = bundle
    const root = scratchBundle(rest)
    await expect(useSharedSseRuntime(root)).rejects.toThrow(GENERATED_SSE_RUNTIME)
  })

  it("fails when the client stops importing the runtime from the expected files", async () => {
    const root = scratchBundle({ ...bundle, "client/types.gen.ts": "export type Options = {}\n" })
    await expect(useSharedSseRuntime(root)).rejects.toThrow("client/types.gen.ts")
  })

  it("fails when another generated file imports the runtime", async () => {
    const root = scratchBundle({
      ...bundle,
      "sdk.gen.ts": 'import type { StreamEvent } from "./core/serverSentEvents.gen.js"\n',
    })
    await expect(useSharedSseRuntime(root)).rejects.toThrow("sdk.gen.ts")
  })
})
