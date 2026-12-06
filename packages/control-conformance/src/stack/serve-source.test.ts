import { describe, expect, it } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { SERVE_SOURCE_DIRS } from "./stack"

const SRC = join(import.meta.dir, "..")
const SERVED_DIRS = ["upstream", "activation", "fakes"] as const

function importedDirs(dir: string): string[] {
  return readdirSync(join(SRC, dir))
    .filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"))
    .flatMap((name) =>
      [...readFileSync(join(SRC, dir, name), "utf8").matchAll(/from "\.\.\/([a-z-]+)\//g)].map(
        (match) => match[1] ?? "",
      ),
    )
}

describe("served fake source hash", () => {
  it("covers every harness folder the served fakes import, so a changed case schema restarts them", () => {
    const imported = new Set(SERVED_DIRS.flatMap(importedDirs).filter((dir) => dir !== "stack"))
    expect([...imported].every((dir) => (SERVE_SOURCE_DIRS as readonly string[]).includes(dir))).toBe(true)
    expect(SERVE_SOURCE_DIRS).toContain("case")
  })
})
