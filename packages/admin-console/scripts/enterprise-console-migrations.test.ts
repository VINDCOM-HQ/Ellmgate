import { afterAll, describe, expect, it } from "bun:test"
import { mkdirSync } from "node:fs"
import { join } from "node:path"
import { createScratchDirSync, removeScratchDirSync } from "@vindcom/platform-core/testing/scratch-dir"
import { consoleMigrationChains, findEnterpriseConsoleMigrationsDir } from "./enterprise-console-migrations"

const scratchDir = createScratchDirSync("ee-con-mig-")
const scratch = scratchDir.path

afterAll(() => {
  removeScratchDirSync(scratchDir)
})

function monorepoAppRoot(label: string): string {
  const appRoot = join(scratch, label, "packages", "admin-console")
  mkdirSync(join(appRoot, "migrations"), { recursive: true })
  return appRoot
}

function monorepoEnterpriseDir(label: string): string {
  const dir = join(scratch, label, "ee", "admin-console-enterprise", "migrations")
  mkdirSync(dir, { recursive: true })
  return dir
}

describe("findEnterpriseConsoleMigrationsDir", () => {
  it("finds the Enterprise chain beside the console in the monorepo", async () => {
    const appRoot = monorepoAppRoot("monorepo")
    const dir = monorepoEnterpriseDir("monorepo")
    expect(await findEnterpriseConsoleMigrationsDir(appRoot)).toBe(
      join(appRoot, "../../ee/admin-console-enterprise/migrations"),
    )
    expect(join(appRoot, "../../ee/admin-console-enterprise/migrations")).toBe(dir)
  })

  it("prefers the monorepo directory over a bundled copy", async () => {
    const appRoot = monorepoAppRoot("both")
    monorepoEnterpriseDir("both")
    mkdirSync(join(appRoot, "enterprise-migrations"), { recursive: true })
    expect(await findEnterpriseConsoleMigrationsDir(appRoot)).toBe(
      join(appRoot, "../../ee/admin-console-enterprise/migrations"),
    )
  })

  it("finds the bundled enterprise-migrations in an Enterprise image", async () => {
    const appRoot = join(scratch, "image", "app")
    mkdirSync(join(appRoot, "enterprise-migrations"), { recursive: true })
    expect(await findEnterpriseConsoleMigrationsDir(appRoot)).toBe(join(appRoot, "enterprise-migrations"))
  })

  it("returns null in a Community tree with neither directory", async () => {
    const appRoot = monorepoAppRoot("community")
    expect(await findEnterpriseConsoleMigrationsDir(appRoot)).toBeNull()
  })
})

describe("consoleMigrationChains", () => {
  it("is the Community chain alone when the Enterprise chain is absent", async () => {
    const appRoot = monorepoAppRoot("chains-community")
    const chains = await consoleMigrationChains(appRoot)
    expect(chains).toEqual([{ name: "community", dir: join(appRoot, "migrations") }])
  })

  it("puts the Enterprise chain after the Community chain when it is present", async () => {
    const appRoot = join(scratch, "chains-image", "app")
    mkdirSync(join(appRoot, "migrations"), { recursive: true })
    mkdirSync(join(appRoot, "enterprise-migrations"), { recursive: true })
    const chains = await consoleMigrationChains(appRoot)
    expect(chains).toEqual([
      { name: "community", dir: join(appRoot, "migrations") },
      { name: "enterprise", dir: join(appRoot, "enterprise-migrations") },
    ])
  })
})
