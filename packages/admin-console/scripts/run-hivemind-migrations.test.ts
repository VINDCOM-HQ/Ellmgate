import { afterAll, describe, expect, it } from "bun:test"
import { mkdirSync } from "node:fs"
import { join } from "node:path"
import { createScratchDirSync, removeScratchDirSync } from "@vindcom/platform-core/testing/scratch-dir"
import { findHiveMindMigrationsDir, resolveHiveMindMigrationsDir } from "./run-hivemind-migrations"

const scratchDir = createScratchDirSync("hm-mig-")
const scratch = scratchDir.path

afterAll(() => {
  removeScratchDirSync(scratchDir)
})

describe("resolveHiveMindMigrationsDir", () => {
  it("resolves to ee/hivemind/migrations in an Enterprise tree", async () => {
    const appRoot = join(scratch, "enterprise", "packages", "admin-console")
    mkdirSync(appRoot, { recursive: true })
    mkdirSync(join(scratch, "enterprise", "ee", "hivemind", "migrations"), { recursive: true })
    const dir = await resolveHiveMindMigrationsDir(appRoot)
    expect(dir.replaceAll("\\", "/")).toMatch(/ee\/hivemind\/migrations$/)
  })

  it("throws for an explicit migrate when HiveMind is absent", async () => {
    const appRoot = join(scratch, "absent", "packages", "admin-console")
    mkdirSync(appRoot, { recursive: true })
    await expect(resolveHiveMindMigrationsDir(appRoot)).rejects.toThrow("HiveMind migrations not found")
  })
})

describe("findHiveMindMigrationsDir", () => {
  it("returns null in a Community tree without ee/hivemind or bundled migrations", async () => {
    const appRoot = join(scratch, "community", "packages", "admin-console")
    mkdirSync(appRoot, { recursive: true })
    expect(await findHiveMindMigrationsDir(appRoot)).toBeNull()
  })

  it("finds the bundled migrations in an Enterprise image", async () => {
    const appRoot = join(scratch, "image", "app")
    mkdirSync(join(appRoot, "hivemind-migrations"), { recursive: true })
    expect(await findHiveMindMigrationsDir(appRoot)).toBe(join(appRoot, "hivemind-migrations"))
  })
})
