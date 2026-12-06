import { describe, expect, it } from "bun:test"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join, relative, resolve, sep } from "node:path"
import { z } from "zod"

const REPO_ROOT = resolve(import.meta.dir, "..", "..", "..", "..", "..")
const Editions = z.object({ enterprise: z.array(z.object({ path: z.string().min(1) })) })

function editionSourceRoots(): string[] {
  const file = join(REPO_ROOT, "editions.json")
  if (!existsSync(file)) return []
  return Editions.parse(JSON.parse(readFileSync(file, "utf8"))).enterprise.map((entry) => join(entry.path, "src"))
}

const SOURCE_ROOTS = ["packages/admin-console/src", "packages/admin-console-core/src", ...editionSourceRoots()].filter(
  (root) => existsSync(join(REPO_ROOT, root)),
)
const CALL = /ConfigSignature\.(sign|verify)\(\{/g

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : sourceFiles(path)
    const production =
      entry.name.endsWith(".ts") && !entry.name.includes(".test.") && !entry.name.includes("test-fixture")
    return production ? [path] : []
  })
}

function callArguments(text: string, start: number): string {
  let depth = 0
  for (let index = start; index < text.length; index += 1) {
    if (text[index] === "{") depth += 1
    if (text[index] === "}") depth -= 1
    if (depth === 0) return text.slice(start, index + 1)
  }
  return text.slice(start)
}

function callsWithoutClock(file: string): string[] {
  const text = readFileSync(file, "utf8")
  return [...text.matchAll(CALL)].flatMap((match) => {
    const open = (match.index ?? 0) + match[0].length - 1
    if (/\bnowSeconds\b/.test(callArguments(text, open))) return []
    const line = text.slice(0, match.index).split("\n").length
    return [`${relative(REPO_ROOT, file).split(sep).join("/")}:${line} ConfigSignature.${match[1]}`]
  })
}

describe("console signed envelopes", () => {
  it("are signed and verified on the console clock, never the wall clock fallback", () => {
    const offenders = SOURCE_ROOTS.flatMap((root) => sourceFiles(join(REPO_ROOT, root))).flatMap(callsWithoutClock)
    expect(offenders).toEqual([])
  })
})
