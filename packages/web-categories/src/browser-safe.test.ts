import { describe, expect, it } from "bun:test"
import { readFile } from "node:fs/promises"
import { join } from "node:path"

const NODE_ONLY_SPECIFIER = /from\s+"(node:[^"]+|\.\/(hash|bundled|manifest|pack))"/

async function reachableModules(entry: string, seen: ReadonlySet<string> = new Set()): Promise<Set<string>> {
  const source = await readFile(join(import.meta.dir, `${entry}.ts`), "utf8")
  const imports = [...source.matchAll(/from\s+"\.\/([^"]+)"/g)].map((match) => match[1] ?? "")
  const next = new Set([...seen, entry])
  const unvisited = imports.filter((name) => !next.has(name))
  const nested = await Promise.all(unvisited.map((name) => reachableModules(name, next)))
  return new Set([...next, ...nested.flatMap((set) => [...set])])
}

describe("browser-safe main entry", () => {
  it("never reaches node-only modules", async () => {
    const modules = await reachableModules("index")
    for (const name of modules) {
      const source = await readFile(join(import.meta.dir, `${name}.ts`), "utf8")
      expect({ name, nodeOnly: NODE_ONLY_SPECIFIER.test(source) }).toEqual({ name, nodeOnly: false })
    }
    expect([...modules].sort()).toEqual(
      ["categories", "decide", "host", "index", "pack-types", "policy-host", "safety-net"].sort(),
    )
  })
})
