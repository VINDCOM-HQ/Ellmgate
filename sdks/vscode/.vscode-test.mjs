import { defineConfig } from "@vscode/test-cli"

export default defineConfig({
  files: "out/test/**/*.test.js",
  version: "1.148.0",
  launchArgs: process.platform === "darwin" ? ["--use-inmemory-secretstorage", "--use-mock-keychain"] : [],
  mocha: {
    ui: "tdd",
    timeout: 60000,
  },
})
