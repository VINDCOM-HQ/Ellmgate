import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { createScratchDirSync, removeScratchDirSync, type ScratchDir } from "@vindcom/platform-core/testing/scratch-dir"
import { hydratePackageDotenvFromDisk } from "./hydrate-package-dotenv.mjs"

const KEY = "ADMIN_CONSOLE_DOTENV_TEST_VALUE"

let scratch: ScratchDir | undefined
let packageRoot = ""
let originalFlag: string | undefined
let originalValue: string | undefined

beforeEach(() => {
  scratch = createScratchDirSync("admin-console-dotenv")
  packageRoot = scratch.path
  writeFileSync(join(packageRoot, ".env"), `${KEY}=from-file\n`)
  originalFlag = process.env.ADMIN_CONSOLE_DOTENV_DISABLED
  originalValue = process.env[KEY]
})

afterEach(() => {
  removeScratchDirSync(scratch)
  scratch = undefined
  packageRoot = ""
  if (originalFlag === undefined) delete process.env.ADMIN_CONSOLE_DOTENV_DISABLED
  else process.env.ADMIN_CONSOLE_DOTENV_DISABLED = originalFlag
  if (originalValue === undefined) delete process.env[KEY]
  else process.env[KEY] = originalValue
})

describe("hydratePackageDotenvFromDisk", () => {
  test("the file wins over a shell export by default", () => {
    delete process.env.ADMIN_CONSOLE_DOTENV_DISABLED
    process.env[KEY] = "from-shell"
    hydratePackageDotenvFromDisk(packageRoot)
    expect(process.env[KEY]).toBe("from-file")
  })

  test("a later dotenv file overrides an earlier one", () => {
    delete process.env.ADMIN_CONSOLE_DOTENV_DISABLED
    writeFileSync(join(packageRoot, ".env.development.local"), `${KEY}=from-local-override\n`)
    hydratePackageDotenvFromDisk(packageRoot)
    expect(process.env[KEY]).toBe("from-local-override")
  })

  for (const flag of ["1", "true", "TRUE"]) {
    test(`ADMIN_CONSOLE_DOTENV_DISABLED=${flag} leaves the ambient environment untouched`, () => {
      process.env.ADMIN_CONSOLE_DOTENV_DISABLED = flag
      process.env[KEY] = "from-shell"
      hydratePackageDotenvFromDisk(packageRoot)
      expect(process.env[KEY]).toBe("from-shell")
    })
  }

  test("an unset value still lets the file win", () => {
    process.env.ADMIN_CONSOLE_DOTENV_DISABLED = "0"
    delete process.env[KEY]
    hydratePackageDotenvFromDisk(packageRoot)
    expect(process.env[KEY]).toBe("from-file")
  })
})
