import { describe, expect, it } from "bun:test"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { z } from "zod"

const PackageScripts = z.object({ scripts: z.record(z.string(), z.string()) })

async function scripts(): Promise<Record<string, string>> {
  const raw = await readFile(join(import.meta.dir, "..", "package.json"), "utf-8")
  return PackageScripts.parse(JSON.parse(raw)).scripts
}

describe("admin console package scripts", () => {
  it("offers no db:push, which would strip the RLS policies and CHECK constraints the migrations create", async () => {
    expect(Object.keys(await scripts())).not.toContain("db:push")
  })

  it("never runs drizzle-kit push, generate or migrate, because the hand-written SQL migrations are the schema", async () => {
    const offenders = Object.entries(await scripts()).filter(([, command]) =>
      /drizzle-kit\s+(push|generate|migrate)\b/.test(command),
    )
    expect(offenders).toEqual([])
  })
})
