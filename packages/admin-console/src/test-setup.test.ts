import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const envFile = join(import.meta.dir, "..", ".env")

function dotenvValue(key: string): string | null {
  try {
    const line = readFileSync(envFile, "utf8")
      .split("\n")
      .find((entry) => entry.startsWith(`${key}=`))
    return line ? line.slice(key.length + 1).trim() : null
  } catch {
    return null
  }
}

describe("test setup database guard", () => {
  it("never leaves a non-test database url in the test environment", () => {
    const value = process.env.DATABASE_URL
    if (value) expect(new URL(value).pathname).toMatch(/test/i)
  })

  it("removes the developer .env database url when it is not a test database", () => {
    const fromDotenv = dotenvValue("DATABASE_URL")
    if (fromDotenv && !/test/i.test(new URL(fromDotenv).pathname)) {
      expect(process.env.DATABASE_URL).not.toBe(fromDotenv)
    }
  })
})
