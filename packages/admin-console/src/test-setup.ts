import { requireIsolatedTestFiles } from "./test-isolation-guard"

function isDeploymentDatabaseUrlKey(key: string): boolean {
  return key === "DATABASE_URL" || (key.endsWith("_DATABASE_URL") && !key.includes("TEST"))
}

const DATABASE_URL_KEYS = Object.keys(process.env).filter(isDeploymentDatabaseUrlKey)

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
