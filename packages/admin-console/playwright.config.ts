import { randomBytes } from "node:crypto"
import { defineConfig, devices } from "@playwright/test"

process.env.ADMIN_SETUP_TOKEN ||= randomBytes(32).toString("hex")

const ci = !!process.env.CI
const port = Number(process.env.PLAYWRIGHT_PORT ?? 5000)
const baseURL = process.env.PLAYWRIGHT_BASE_URL ?? `http://127.0.0.1:${port}`
const target = process.env.PLAYWRIGHT_TARGET === "build" ? "build" : "dev"
const externalServer = process.env.PLAYWRIGHT_REUSE_SERVER === "1"
const forwardedProto = new URL(baseURL).protocol.replace(":", "")

const devServer = {
  command: `bun run scripts/startup.ts && bun run sync:branding && vite dev --port ${port} --strictPort`,
  env: { ...process.env, E2E_WIKI_FIXTURE: "1" },
}

const builtServer = {
  command: "bun run build && bun server.js",
  env: {
    ...process.env,
    NODE_ENV: "production",
    HOST: "127.0.0.1",
    PORT: String(port),
    PROTOCOL_HEADER: "x-forwarded-proto",
    E2E_WIKI_FIXTURE: "",
  },
}

const server = target === "build" ? builtServer : devServer

export default defineConfig({
  testDir: "./e2e",
  testMatch: "**/*.e2e.ts",
  testIgnore: ["**/*.test.ts", "**/src/**", "**/test/**"],
  outputDir: "./e2e/test-results",
  globalSetup: "./e2e/global-setup.ts",
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: true,
  forbidOnly: ci,
  retries: ci ? 1 : 0,
  reporter: [["line"]],
  webServer: {
    command: server.command,
    url: baseURL,
    reuseExistingServer: externalServer || (!ci && target === "dev"),
    timeout: target === "build" ? 600_000 : 180_000,
    env: server.env,
  },
  use: {
    baseURL,
    ...(target === "build" ? { extraHTTPHeaders: { "X-Forwarded-Proto": forwardedProto } } : {}),
    trace: "on-first-retry",
    screenshot: "only-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
})
