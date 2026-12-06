import { afterAll, describe, expect, test } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import path from "node:path"
import { createScratchDirSync, removeScratchDirSync } from "../src/testing/scratch-dir"

const FIXTURES = path.join(import.meta.dir, "fixtures/enrollment")
const GENERATOR = path.join(FIXTURES, "generator/gen-user-key-fixtures.mjs")
const OUTPUT_DIR = createScratchDirSync("ellmgate-user-key-fixtures")
const OUTPUT = OUTPUT_DIR.path

afterAll(() => removeScratchDirSync(OUTPUT_DIR))

function userKeyFiles(directory: string): string[] {
  return readdirSync(directory)
    .filter((name) => name.startsWith("user-key-") && name.endsWith(".json"))
    .sort()
}

function parse(directory: string, name: string): unknown {
  return JSON.parse(readFileSync(path.join(directory, name), "utf8"))
}

describe("user-key fixture generator", () => {
  const run = Bun.spawnSync([process.execPath, GENERATOR, OUTPUT])

  test("runs to completion", () => {
    expect(new TextDecoder().decode(run.stderr)).toBe("")
    expect(run.exitCode).toBe(0)
  })

  test("writes exactly the committed set of fixture files", () => {
    expect(userKeyFiles(OUTPUT)).toEqual(userKeyFiles(FIXTURES))
  })

  for (const name of userKeyFiles(FIXTURES)) {
    test(`reproduces ${name}`, () => {
      expect(parse(OUTPUT, name)).toEqual(parse(FIXTURES, name))
    })
  }
})
