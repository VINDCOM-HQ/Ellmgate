const config = {
  testDir: ".",
  testMatch: [
    "packages/admin-console/e2e/**/*.e2e.ts",
    "packages/desktop/ui/e2e/**/*.spec.ts",
    "packages/webui/e2e/**/*.e2e.ts",
  ],
  testIgnore: [
    "**/*.test.ts",
    "**/node_modules/**",
    "sdks/**",
    "packages/**/src/**",
    "packages/**/test/**",
    "ee/hivemind/**",
  ],
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  reporter: [["line"]],
}

export default config
