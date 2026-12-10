import { defineConfig, devices } from "@playwright/test"

const ci = !!process.env.CI
const port = Number(process.env.PLAYWRIGHT_PORT ?? 3333)
const baseURL = process.env.PLAYWRIGHT_BASE_URL ?? `http://127.0.0.1:${port}`
const serverHost = process.env.PLAYWRIGHT_SERVER_HOST ?? "localhost"
const serverPort = process.env.PLAYWRIGHT_SERVER_PORT ?? "4096"
const command = `bun run e2e:server -- --host 127.0.0.1 --port ${port}`
const engineProxyPrefix = process.env.PLAYWRIGHT_ENGINE_PROXY_PREFIX
const engineAuthorization = process.env.ELLMGATE_E2E_ENGINE_AUTHORIZATION
const engineProxyEnv: Record<string, string> = engineProxyPrefix
  ? {
      ELLMGATE_ENGINE_PROXY_TARGET: `http://${serverHost}:${serverPort}`,
      VITE_ELLMGATE_ENGINE_PROXY_PREFIX: engineProxyPrefix,
      ...(engineAuthorization ? { ELLMGATE_ENGINE_PROXY_AUTHORIZATION: engineAuthorization } : {}),
    }
  : {}
const reuse = !ci
const harnessBuildAndStartMs = 300_000

export default defineConfig({
  testDir: "./e2e/journeys",
  testMatch: "**/*.spec.ts",
  testIgnore: ["**/*.test.ts", "**/src/**"],
  outputDir: "./e2e/test-results",
  timeout: 60_000,
  globalTimeout: ci ? 20 * 60_000 : undefined,
  expect: {
    timeout: 10_000,
  },
  fullyParallel: true,
  forbidOnly: ci,
  retries: ci ? 1 : 0,
  workers: ci ? 2 : undefined,
  reporter: [["html", { outputFolder: "e2e/playwright-report", open: "never" }], ["line"]],
  webServer: {
    command,
    url: baseURL,
    reuseExistingServer: reuse,
    timeout: harnessBuildAndStartMs,
    stdout: "pipe",
    stderr: "pipe",
    env: {
      VITE_ELLMGATE_SERVER_HOST: serverHost,
      VITE_ELLMGATE_SERVER_PORT: serverPort,
      ...engineProxyEnv,
    },
  },
  use: {
    baseURL,
    trace: "on-first-retry",
    screenshot: "only-on-failure",
    video: ci ? "off" : "retain-on-failure",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
})
