#!/usr/bin/env bun
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { parse } from "dotenv"
import { ensureDatabase } from "./run-migrations"

const APP_ROOT = join(import.meta.dir, "..")
const DOTENV_PRECEDENCE = [".env", ".env.local", ".env.development", ".env.development.local"] as const
const DEFAULT_SCRATCH_DATABASE = "admin_console_e2e_mcp_test"
const DEFAULT_PORT = "5522"
const DISPOSABLE_DATABASE_NAME = /test/i

function dotenvChain(): Record<string, string> {
  let merged: Record<string, string> = {}
  for (const name of DOTENV_PRECEDENCE) {
    const path = join(APP_ROOT, name)
    if (!existsSync(path)) continue
    merged = { ...merged, ...parse(readFileSync(path, "utf-8")) }
  }
  return merged
}

function scratchDatabaseUrl(baseUrl: string | undefined): string {
  if (!baseUrl) {
    throw new Error("DATABASE_URL is not configured for packages/admin-console")
  }
  const name = process.env.E2E_SCRATCH_DATABASE?.trim() || DEFAULT_SCRATCH_DATABASE
  if (!DISPOSABLE_DATABASE_NAME.test(name)) {
    throw new Error(`Refusing to run end-to-end tests against "${name}": a scratch database name must contain "test"`)
  }
  const url = new URL(baseUrl)
  url.pathname = `/${name}`
  return url.toString()
}

const fileEnv = dotenvChain()
const inherited = { ...process.env, ...fileEnv }
const databaseUrl = scratchDatabaseUrl(inherited.DATABASE_URL)
const port = process.env.PLAYWRIGHT_PORT?.trim() || DEFAULT_PORT
const baseUrl = process.env.PLAYWRIGHT_BASE_URL?.trim() || `http://127.0.0.1:${port}`

await ensureDatabase(databaseUrl)

const childEnv: Record<string, string> = {}
for (const [key, value] of Object.entries(inherited)) {
  if (value !== undefined) childEnv[key] = value
}
for (const key of Object.keys(childEnv)) {
  if (key.endsWith("_DATABASE_URL") && key !== "GATEWAY_DATABASE_URL") delete childEnv[key]
}

const child = Bun.spawn(["bunx", "playwright", "test", "--config", "playwright.config.ts", ...Bun.argv.slice(2)], {
  cwd: APP_ROOT,
  stdio: ["inherit", "inherit", "inherit"],
  env: {
    ...childEnv,
    ADMIN_CONSOLE_DOTENV_DISABLED: "1",
    DATABASE_URL: databaseUrl,
    PLAYWRIGHT_PORT: port,
    PLAYWRIGHT_BASE_URL: baseUrl,
    ADMIN_CONSOLE_URL: baseUrl,
    GATEWAY_URL: childEnv.GATEWAY_URL ?? "https://127.0.0.1:8787",
    E2E_WIKI_FIXTURE: "1",
  },
})

process.exit(await child.exited)
