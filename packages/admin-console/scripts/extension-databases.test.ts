import { afterAll, describe, expect, it } from "bun:test"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createScratchDirSync, removeScratchDirSync } from "@vindcom/platform-core/testing/scratch-dir"
import {
  EXTENSION_DATABASES_MANIFEST,
  ExtensionDatabasesManifestInvalid,
  configuredExtensionDatabases,
  findExtensionDatabases,
  parseExtensionDatabasesManifest,
} from "./extension-databases"

const scratchDir = createScratchDirSync("ext-db-")
const scratch = scratchDir.path

afterAll(() => {
  removeScratchDirSync(scratchDir)
})

const ENTRY = {
  name: "sample",
  label: "Sample",
  urlEnv: "SAMPLE_DATABASE_URL",
  ledgerTable: "_sample_migrations",
  migrationsDirs: ["../sample/migrations", "sample-migrations"],
}

function manifest(entries: readonly unknown[]): string {
  return JSON.stringify({ databases: entries })
}

function writeEditions(root: string, enterpriseRoot: string): void {
  const editions = {
    schemaVersion: 1,
    enterpriseRoot,
    communityExport: { excludePaths: [enterpriseRoot] },
    enterprise: [],
  }
  writeFileSync(join(root, "editions.json"), JSON.stringify(editions))
}

describe("parseExtensionDatabasesManifest", () => {
  it("reads a valid entry", () => {
    expect(parseExtensionDatabasesManifest("m.json", manifest([ENTRY]))).toEqual([ENTRY])
  })

  it.each([
    ["a ledger table that is not a plain identifier", { ...ENTRY, ledgerTable: "x; DROP TABLE users" }],
    ["an environment name that is not upper case", { ...ENTRY, urlEnv: "sample_url" }],
    ["a migrations directory that climbs two levels", { ...ENTRY, migrationsDirs: ["../../etc"] }],
    ["an absolute migrations directory", { ...ENTRY, migrationsDirs: ["/etc"] }],
    ["no migrations directory", { ...ENTRY, migrationsDirs: [] }],
    ["a bad name", { ...ENTRY, name: "Sample" }],
  ])("refuses %s", (_label, entry) => {
    expect(() => parseExtensionDatabasesManifest("m.json", manifest([entry]))).toThrow(
      ExtensionDatabasesManifestInvalid,
    )
  })

  it("refuses a duplicate name and text that is not JSON", () => {
    expect(() => parseExtensionDatabasesManifest("m.json", manifest([ENTRY, ENTRY]))).toThrow(
      ExtensionDatabasesManifestInvalid,
    )
    expect(() => parseExtensionDatabasesManifest("m.json", "{")).toThrow(ExtensionDatabasesManifestInvalid)
  })
})

describe("findExtensionDatabases", () => {
  it("finds nothing in a Community tree", async () => {
    const appRoot = join(scratch, "community", "packages", "admin-console")
    mkdirSync(appRoot, { recursive: true })
    expect(await findExtensionDatabases(appRoot)).toEqual([])
  })

  it("finds nothing in a Community tree that keeps editions.json without the Enterprise packages", async () => {
    const root = join(scratch, "community-with-editions")
    const appRoot = join(root, "packages", "admin-console")
    mkdirSync(appRoot, { recursive: true })
    writeEditions(root, "ee")
    expect(await findExtensionDatabases(appRoot)).toEqual([])
  })

  it("resolves the migrations next to the Enterprise package in the monorepo", async () => {
    const root = join(scratch, "monorepo")
    const appRoot = join(root, "packages", "admin-console")
    const enterprise = join(root, "ee", "admin-console-enterprise")
    mkdirSync(appRoot, { recursive: true })
    mkdirSync(enterprise, { recursive: true })
    mkdirSync(join(root, "ee", "sample", "migrations"), { recursive: true })
    writeEditions(root, "ee")
    writeFileSync(join(enterprise, EXTENSION_DATABASES_MANIFEST), manifest([ENTRY]))
    const [found] = await findExtensionDatabases(appRoot)
    expect(found?.name).toBe("sample")
    expect(found?.migrationsDir).toBe(join(root, "ee", "sample", "migrations"))
  })

  it("follows the Enterprise root that editions.json names", async () => {
    const root = join(scratch, "renamed-root")
    const appRoot = join(root, "packages", "admin-console")
    const enterprise = join(root, "enterprise", "admin-console-enterprise")
    mkdirSync(appRoot, { recursive: true })
    mkdirSync(enterprise, { recursive: true })
    mkdirSync(join(root, "enterprise", "sample", "migrations"), { recursive: true })
    mkdirSync(join(root, "ee", "admin-console-enterprise"), { recursive: true })
    writeFileSync(join(root, "ee", "admin-console-enterprise", EXTENSION_DATABASES_MANIFEST), manifest([]))
    writeEditions(root, "enterprise")
    writeFileSync(join(enterprise, EXTENSION_DATABASES_MANIFEST), manifest([ENTRY]))
    const [found] = await findExtensionDatabases(appRoot)
    expect(found?.migrationsDir).toBe(join(root, "enterprise", "sample", "migrations"))
  })

  it("prefers the monorepo manifest over a bundled copy", async () => {
    const root = join(scratch, "both")
    const appRoot = join(root, "packages", "admin-console")
    const enterprise = join(root, "ee", "admin-console-enterprise")
    mkdirSync(join(appRoot, "sample-migrations"), { recursive: true })
    mkdirSync(enterprise, { recursive: true })
    mkdirSync(join(root, "ee", "sample", "migrations"), { recursive: true })
    writeEditions(root, "ee")
    writeFileSync(join(enterprise, EXTENSION_DATABASES_MANIFEST), manifest([ENTRY]))
    writeFileSync(join(appRoot, EXTENSION_DATABASES_MANIFEST), manifest([ENTRY]))
    const [found] = await findExtensionDatabases(appRoot)
    expect(found?.migrationsDir).toBe(join(root, "ee", "sample", "migrations"))
  })

  it("resolves the bundled migrations in an image", async () => {
    const appRoot = join(scratch, "image", "app")
    mkdirSync(join(appRoot, "sample-migrations"), { recursive: true })
    writeFileSync(join(appRoot, EXTENSION_DATABASES_MANIFEST), manifest([ENTRY]))
    const [found] = await findExtensionDatabases(appRoot)
    expect(found?.migrationsDir).toBe(join(appRoot, "sample-migrations"))
  })

  it("skips a database whose migrations are not part of the build", async () => {
    const appRoot = join(scratch, "partial", "app")
    mkdirSync(appRoot, { recursive: true })
    writeFileSync(join(appRoot, EXTENSION_DATABASES_MANIFEST), manifest([ENTRY]))
    expect(await findExtensionDatabases(appRoot)).toEqual([])
  })
})

describe("configuredExtensionDatabases", () => {
  it("keeps only the databases whose URL is set", () => {
    const database = { ...ENTRY, migrationsDir: "/m" }
    expect(configuredExtensionDatabases([database], {})).toEqual([])
    expect(configuredExtensionDatabases([database], { SAMPLE_DATABASE_URL: "postgres://x" })).toEqual([
      { database, url: "postgres://x" },
    ])
  })
})
