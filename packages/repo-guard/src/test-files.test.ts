import { describe, expect, it } from "bun:test"
import { isTestFile, semgrepTestExcludes, TEST_DIRECTORIES, TEST_FILE_SUFFIXES } from "./test-files"

describe("isTestFile", () => {
  it("treats the Semgrep test file names as tests", () => {
    for (const path of [
      "packages/admin-console/src/lib/server/session-store.test.ts",
      "packages/webui/src/app.test.tsx",
      "packages/x/a.test.js",
      "packages/x/a.test.mjs",
      "packages/x/a.spec.ts",
      "packages/admin-console/login.e2e.ts",
      "packages/repo-guard/src/testing/temp-repo.test-support.ts",
      "packages/gateway/src/providers/bedrock_tests.rs",
      "packages/gateway/src/a_test.rs",
      "root.test.ts",
    ]) {
      expect(isTestFile(path)).toBe(true)
    }
  })

  it("treats every file below a test folder as a test, fixtures included", () => {
    for (const path of [
      "packages/platform-core/test/fixtures/enrollment/protocol-tokens.json",
      "packages/gateway/tests/web_support/mod.rs",
      "packages/admin-console/e2e/helpers/enrollment-fleet.ts",
      "packages/x/__tests__/a.ts",
      "packages/admin-console/test-support/db.ts",
      "packages/gateway/src/routes/mcp/tests/auth.rs",
      "test/a.ts",
    ]) {
      expect(isTestFile(path)).toBe(true)
    }
  })

  it("keeps shipped and possibly shipped code out, testing and fixtures folders included", () => {
    for (const path of [
      "packages/gateway/src/main.rs",
      "packages/sdk/js/src/testing/fake-engine.ts",
      "packages/platform-core/src/testing/credential-fixtures.ts",
      "packages/ellmgate-engine/crates/ellmgate-engine/src/testing/credential_fixtures.rs",
      "packages/gateway/src/test_support/jwt.rs",
      "packages/safe-remove-rs/src/test_support.rs",
      "packages/engine-config-rs/fixtures/policy-resolution.parity.json",
      "packages/ellmgate-engine/crates/ellmgate-engine/src/enrollment/fixtures/trust-anchor-v1.json",
      "packages/ellmgate-engine/crates/ellmgate-engine/src/enrollment/test_console.rs",
      "packages/x/src/dlp/tests.rs",
      ".github/workflows/guard.yml",
      "packages/gateway/.env.example",
      "packages/x/latest/a.ts",
      "packages/x/contest.ts",
      "packages/x/attest.test.ts.bak",
      "packages/x/test",
    ]) {
      expect(isTestFile(path)).toBe(false)
    }
  })

  it("needs a name before a test suffix", () => {
    expect(isTestFile("packages/x/.test.ts")).toBe(false)
    expect(isTestFile("packages/x/_tests.rs")).toBe(false)
  })

  it("normalises separators and a leading ./", () => {
    expect(isTestFile("packages\\x\\test\\a.ts")).toBe(true)
    expect(isTestFile("./packages/x/a.test.ts")).toBe(true)
  })

  it("fails closed on absolute, empty, traversing and control-character paths", () => {
    for (const path of [
      "",
      "src/a.ts\n::warning::x/b.test.ts",
      "src/a\u0000.test.ts",
      "/scan/packages/x/a.test.ts",
      "packages/x/test/../../src/a.ts",
      "packages//x/a.test.ts",
      "packages/./test/a.ts",
      "<no file reported>",
      "<commit message>",
    ]) {
      expect(isTestFile(path)).toBe(false)
    }
  })

  it("is case sensitive, like the Linux runners", () => {
    expect(isTestFile("packages/x/a.TEST.ts")).toBe(false)
    expect(isTestFile("packages/Test/a.ts")).toBe(false)
  })
})

describe("one definition", () => {
  it("renders exactly the Semgrep exclusion list", () => {
    expect(semgrepTestExcludes()).toBe(
      "*.test.ts *.test.tsx *.test.js *.test.mjs *.spec.ts *.e2e.ts *.test-support.ts *_tests.rs *_test.rs test tests e2e __tests__ test-support",
    )
  })

  it("names no folder that holds shipped code", () => {
    const names: readonly string[] = [...TEST_DIRECTORIES, ...TEST_FILE_SUFFIXES]
    for (const shipped of [
      "src",
      "testing",
      "fixtures",
      "test_support",
      "testdata",
      "benches",
      "lib",
      "packages",
      "ee",
    ]) {
      expect(names).not.toContain(shipped)
    }
  })
})
