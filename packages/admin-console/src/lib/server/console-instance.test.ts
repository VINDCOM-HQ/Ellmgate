import { describe, expect, it } from "bun:test"
import { readdirSync } from "node:fs"
import { join } from "node:path"
import { bundledSchemaVersion, consoleInstanceId, highestMigrationNumber } from "./console-instance"

const APP_ROOT = join(import.meta.dir, "..", "..", "..")

describe("console instance registry", () => {
  it("reads the highest numbered migration and ignores rollbacks and other files", () => {
    expect(
      highestMigrationNumber([
        "0001_init.sql",
        "0283_console_instance.sql",
        "0099_other.sql",
        "rollback",
        "0300_draft.sql.bak",
        "README.md",
      ]),
    ).toBe(283)
    expect(highestMigrationNumber([])).toBeNull()
    expect(highestMigrationNumber(["notes.sql"])).toBeNull()
  })

  it("reports the schema version this build migrates to, at or past the data key ring", async () => {
    const files = readdirSync(join(APP_ROOT, "migrations"))
    const version = await bundledSchemaVersion(APP_ROOT)
    expect(version).toBe(highestMigrationNumber(files))
    expect(version).toBeGreaterThanOrEqual(283)
  })

  it("names this process with an id the registry constraint accepts", () => {
    expect(consoleInstanceId()).toMatch(/^console-[0-9a-f-]{36}$/)
    expect(consoleInstanceId()).toBe(consoleInstanceId())
  })
})
