import { afterEach, describe, expect, it } from "bun:test"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { createScratchDirSync, removeScratchDirSync, type ScratchDir } from "../packages/platform-core/src/testing/scratch-dir"
import { assertPackageDir, launchWithPackageEnv, packageEnvironment, parseDotenv } from "./dev-launch"

const made: ScratchDir[] = []

function scratch(): string {
  const dir = createScratchDirSync("dev-launch-")
  made.push(dir)
  return dir.path
}

function packageDir(env: string | null): string {
  const dir = scratch()
  writeFileSync(join(dir, "package.json"), "{}")
  if (env !== null) writeFileSync(join(dir, ".env"), env)
  return dir
}

afterEach(() => {
  for (const dir of made.splice(0)) removeScratchDirSync(dir)
})

describe("parseDotenv", () => {
  it("reads assignments and skips blank and hash lines", () => {
    const text = "# heading\n\nELLMGATE_ENV=development\r\nexport ELLMGATE_ALLOW_LOCAL_HTTP = true\n  # indented\n"
    expect(parseDotenv(text)).toEqual({ ELLMGATE_ENV: "development", ELLMGATE_ALLOW_LOCAL_HTTP: "true" })
  })

  it("unquotes values and drops trailing inline remarks only outside quotes", () => {
    const text = 'A="has # inside"\nB=\'single\'\nC=plain # trailing\nD=a#b\nE=\n'
    expect(parseDotenv(text)).toEqual({ A: "has # inside", B: "single", C: "plain", D: "a#b", E: "" })
  })

  it("ignores lines that are not assignments", () => {
    expect(parseDotenv("not an assignment\n1BAD=x\nGOOD=y")).toEqual({ GOOD: "y" })
  })
})

describe("packageEnvironment", () => {
  it("adds the package .env and lets the shell win", () => {
    const dir = packageDir("ELLMGATE_ENV=development\nFROM_FILE=1\n")
    const env = packageEnvironment(dir, { ELLMGATE_ENV: "production", PATH: "p", UNSET: undefined })
    expect(env).toEqual({ ELLMGATE_ENV: "production", FROM_FILE: "1", PATH: "p" })
  })

  it("passes the shell through when the package has no .env", () => {
    expect(packageEnvironment(packageDir(null), { PATH: "p" })).toEqual({ PATH: "p" })
  })
})

describe("launchWithPackageEnv", () => {
  it("refuses a folder that is not a package", () => {
    expect(() => assertPackageDir(scratch())).toThrow("must run from a package folder")
  })

  it("refuses an empty command", async () => {
    await expect(launchWithPackageEnv(packageDir(null), [])).rejects.toThrow("needs a command")
  })

  const node = Bun.which("node")

  it.skipIf(node === null)("gives a non-Bun child the package .env, which Bun alone does not pass to scripts", async () => {
    const dir = packageDir("DEV_LAUNCH_PROBE=from-dotenv\n")
    const out = join(dir, "seen.txt")
    const code = await launchWithPackageEnv(dir, [
      node ?? "node",
      "-e",
      `require("node:fs").writeFileSync(${JSON.stringify(out)}, String(process.env.DEV_LAUNCH_PROBE))`,
    ])
    expect(code).toBe(0)
    expect(await Bun.file(out).text()).toBe("from-dotenv")
  })
})
