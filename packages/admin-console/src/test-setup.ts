import { requireIsolatedTestFiles } from "./test-isolation-guard"

const DATABASE_URL_KEYS = ["DATABASE_URL", "HIVEMIND_DATABASE_URL", "GATEWAY_DATABASE_URL"]

function isTestDatabase(value: string): boolean {
  try {
    return /test/i.test(new URL(value).pathname)
  } catch {
    return false
  }
}

const rejected = DATABASE_URL_KEYS.filter((key) => {
  const value = process.env[key]
  return typeof value === "string" && value.length > 0 && !isTestDatabase(value)
})

for (const key of rejected) delete process.env[key]
if (rejected.length > 0) delete process.env.REDIS_URL

requireIsolatedTestFiles()
