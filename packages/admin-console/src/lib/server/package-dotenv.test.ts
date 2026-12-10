import { afterEach, describe, expect, it } from "bun:test"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { createScratchDirSync, removeScratchDirSync, type ScratchDir } from "@vindcom/platform-core/testing/scratch-dir"
import { dotenvFileNames, loadPackageDotenv } from "./package-dotenv"

let scratch: ScratchDir | undefined

afterEach(() => {
  removeScratchDirSync(scratch)
  scratch = undefined
})

function packageRoot(files: Record<string, string>): string {
  scratch = createScratchDirSync("package-dotenv-test")
  for (const [name, text] of Object.entries(files)) writeFileSync(join(scratch.path, name), text)
  return scratch.path
}

describe("dotenvFileNames", () => {
  it("lists the files in the order Vite reads them, later files winning", () => {
    expect(dotenvFileNames("development")).toEqual([".env", ".env.local", ".env.development", ".env.development.local"])
  })
})

describe("loadPackageDotenv", () => {
  it("merges the package files with later files winning, for every key and not only VITE_ ones", () => {
    const root = packageRoot({
      ".env": "DATABASE_URL=postgres://base/db_test\nSSO_PROVIDER=entra\nONLY_BASE=1\n",
      ".env.local": "SSO_PROVIDER=okta\n",
      ".env.production": "SSO_PROVIDER=keycloak\nMODE_ONLY=yes\n",
      ".env.production.local": "MODE_ONLY=local\n",
      ".env.development": "IGNORED_OTHER_MODE=1\n",
    })
    expect(loadPackageDotenv("production", root, {})).toEqual({
      DATABASE_URL: "postgres://base/db_test",
      SSO_PROVIDER: "keycloak",
      ONLY_BASE: "1",
      MODE_ONLY: "local",
    })
  })

  it("lets the process environment override the files, as Vite's loadEnv with an empty prefix does", () => {
    const root = packageRoot({ ".env": "SSO_PROVIDER=entra\nREDIS_URL=redis://file\n" })
    expect(loadPackageDotenv("production", root, { SSO_PROVIDER: "google", EXTRA: "shell", UNSET: undefined })).toEqual(
      {
        SSO_PROVIDER: "google",
        REDIS_URL: "redis://file",
        EXTRA: "shell",
      },
    )
  })

  it.each(["1", "true", " TRUE "])(
    "reads no package file when ADMIN_CONSOLE_DOTENV_DISABLED is %p, as in CI",
    (flag) => {
      const root = packageRoot({ ".env": "GATEWAY_PUBLIC_URL=https://retired.example\nREDIS_URL=redis://file\n" })
      expect(loadPackageDotenv("development", root, { ADMIN_CONSOLE_DOTENV_DISABLED: flag, EXTRA: "shell" })).toEqual({
        ADMIN_CONSOLE_DOTENV_DISABLED: flag,
        EXTRA: "shell",
      })
    },
  )

  it("still reads the package files when ADMIN_CONSOLE_DOTENV_DISABLED is any other value", () => {
    const root = packageRoot({ ".env": "REDIS_URL=redis://file\n" })
    expect(loadPackageDotenv("development", root, { ADMIN_CONSOLE_DOTENV_DISABLED: "0" }).REDIS_URL).toBe(
      "redis://file",
    )
  })

  it("keeps dollar signs literal, matching what server.js hydrates into process.env", () => {
    const root = packageRoot({ ".env": "DB_PASSWORD=pa$word${HOME}\n" })
    expect(loadPackageDotenv("production", root, {}).DB_PASSWORD).toBe("pa$word${HOME}")
  })

  it("returns only the process environment when the package has no dotenv files", () => {
    const root = packageRoot({})
    expect(loadPackageDotenv("development", root, { A: "1" })).toEqual({ A: "1" })
  })

  it("refuses the mode name local, which collides with the .local suffix", () => {
    const root = packageRoot({})
    expect(() => loadPackageDotenv("local", root, {})).toThrow("local")
  })
})
