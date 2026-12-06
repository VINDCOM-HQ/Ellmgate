import { describe, expect, it } from "bun:test"
import { existsSync, readdirSync } from "node:fs"
import { dirname } from "node:path"
import { removeScratchDir } from "@vindcom/platform-core/testing/scratch-dir"
import { stageMigrations } from "./scratch-postgres.test-fixture"

describe("stageMigrations", () => {
  it("copies only the included migrations into a scratch directory", async () => {
    const staged = await stageMigrations((file) => file.startsWith("0001_"))
    try {
      expect(readdirSync(staged.path).filter((file) => file.endsWith(".sql"))).toEqual([
        expect.stringMatching(/^0001_/),
      ])
    } finally {
      await removeScratchDir(staged)
    }
  })

  it("removes the staged directory when a copy fails", async () => {
    const targets: string[] = []
    const failingCopy = async (_from: string, to: string): Promise<void> => {
      targets.push(to)
      throw new Error("disk full")
    }
    await expect(stageMigrations(() => true, failingCopy)).rejects.toThrow("disk full")
    expect(targets).toHaveLength(1)
    expect(existsSync(dirname(targets[0] ?? ""))).toBe(false)
  })
})
