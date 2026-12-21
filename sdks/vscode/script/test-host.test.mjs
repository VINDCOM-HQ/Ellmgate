import { expect, test } from "bun:test"
import config from "../.vscode-test.mjs"

test("the macOS integration host uses disposable secrets and a mock Keychain", () => {
  const args = config.launchArgs ?? []
  if (process.platform === "darwin") {
    expect(args).toContain("--use-inmemory-secretstorage")
    expect(args).toContain("--use-mock-keychain")
  } else {
    expect(args).not.toContain("--use-mock-keychain")
  }
})
