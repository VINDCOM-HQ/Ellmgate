import { describe, expect, it } from "bun:test"
import { readdir, readFile } from "node:fs/promises"
import { join } from "node:path"
import { BuiltInHarnessFiles } from "./built-in-harness-files"

const here = (import.meta as ImportMeta & { dir: string }).dir
const sharedDir = join(here, "built-in-harness")
const engineDir = join(here, "..", "..", "..", "ellmgate-engine", "crates", "ellmgate-engine", "assets", "harness", "builtin")

async function jsonFiles(dir: string): Promise<string[]> {
  return (await readdir(dir)).filter((name) => name.endsWith(".json")).sort()
}

describe("BuiltInHarnessFiles", () => {
  it("ships the same built-in harness files as the engine embeds", async () => {
    const [shared, embedded] = await Promise.all([jsonFiles(sharedDir), jsonFiles(engineDir)])
    expect(shared).toEqual(embedded)
    expect(shared.length).toBeGreaterThan(0)
  })

  it("holds byte for byte the files the engine embeds", async () => {
    for (const name of await jsonFiles(engineDir)) {
      const [shared, embedded] = await Promise.all([
        readFile(join(sharedDir, name)),
        readFile(join(engineDir, name)),
      ])
      expect({ name, same: shared.equals(embedded) }).toEqual({ name, same: true })
    }
  })

  it("exports every shared file once, parsed, under its agent name", async () => {
    const names = (await jsonFiles(sharedDir)).map((file) => file.replace(/\.json$/, ""))
    const exported = BuiltInHarnessFiles.ALL.map((entry) => (entry as { name?: unknown }).name)
    expect([...exported].sort()).toEqual(names)
  })
})
