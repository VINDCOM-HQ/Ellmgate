import { describe, expect, it } from "bun:test"
import { readFileSync, readdirSync, statSync } from "node:fs"
import path from "node:path"
import { z } from "zod"

const SOURCE_ROOT = path.resolve(import.meta.dir, "..")
const CATALOG = path.resolve(import.meta.dir, "../../../../sdk/contract/v1/route-catalog.json")

const Catalog = z.object({
  routes: z.array(z.object({ operationId: z.string(), idempotencyKey: z.boolean() }).loose()),
})

function sourceFiles(directory: string): string[] {
  return readdirSync(directory).flatMap((name) => {
    const full = path.join(directory, name)
    if (statSync(full).isDirectory()) return sourceFiles(full)
    if (!/\.(ts|tsx)$/.test(name) || /\.test\.(ts|tsx)$/.test(name)) return []
    return [full]
  })
}

function argumentText(source: string, open: number): string {
  const closing = [...source.slice(open)].reduce<{ depth: number; end: number }>(
    (state, char, index) => {
      if (state.end >= 0) return state
      const depth = char === "(" ? state.depth + 1 : char === ")" ? state.depth - 1 : state.depth
      return { depth, end: depth === 0 ? index : -1 }
    },
    { depth: 0, end: -1 },
  ).end
  return source.slice(open, closing < 0 ? source.length : open + closing + 1)
}

function callsOf(operation: string): Array<{ file: string; text: string }> {
  const pattern = new RegExp(`\\.${operation}\\(`, "g")
  return sourceFiles(SOURCE_ROOT).flatMap((file) => {
    const source = readFileSync(file, "utf8")
    return [...source.matchAll(pattern)].map((match) => ({
      file: path.relative(SOURCE_ROOT, file),
      text: argumentText(source, (match.index ?? 0) + match[0].length - 1),
    }))
  })
}

describe("engine commands that honour Idempotency-Key", () => {
  const idempotent = Catalog.parse(JSON.parse(readFileSync(CATALOG, "utf8")))
    .routes.filter((route) => route.idempotencyKey)
    .map((route) => route.operationId)

  it("are named by the route catalogue", () => {
    expect(idempotent).toContain("startTurn")
  })

  it("are always sent with a key minted for the user action", () => {
    const missing = idempotent.flatMap((operation) =>
      callsOf(operation)
        .filter((call) => !call.text.includes('"Idempotency-Key": idempotencyKey()'))
        .map((call) => `${operation} in ${call.file}`),
    )
    expect(missing).toEqual([])
  })
})
