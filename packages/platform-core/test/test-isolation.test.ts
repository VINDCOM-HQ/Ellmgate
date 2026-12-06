import { afterEach, describe, expect, it } from "bun:test"
import os from "node:os"
import path from "node:path"
import { TestIsolation } from "../src/security/test-isolation"
import { CredentialKeystore } from "../src/security/credential-keystore"

const saved = {
  managed: process.env.ELLMGATE_MANAGED_CONFIG_DIR,
  testManaged: process.env.ELLMGATE_TEST_MANAGED_CONFIG_DIR,
  optIn: process.env[TestIsolation.REAL_KEYSTORE_OPT_IN],
}

function restore(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name]
  else process.env[name] = value
}

afterEach(() => {
  restore("ELLMGATE_MANAGED_CONFIG_DIR", saved.managed)
  restore("ELLMGATE_TEST_MANAGED_CONFIG_DIR", saved.testManaged)
  restore(TestIsolation.REAL_KEYSTORE_OPT_IN, saved.optIn)
})

describe("test isolation guard", () => {
  it("recognises the bun test runtime", () => {
    expect(TestIsolation.isTestRuntime()).toBe(true)
  })

  it("never resolves the real managed folder when no override is set under test", () => {
    delete process.env.ELLMGATE_MANAGED_CONFIG_DIR
    delete process.env.ELLMGATE_TEST_MANAGED_CONFIG_DIR
    const realRoot = path.join(os.homedir(), "Library", "Application Support")
    const resolved = TestIsolation.managedDirFallback(() => path.join(realRoot, "ellmgate"))
    expect(resolved.startsWith(realRoot)).toBe(false)
    expect(resolved.startsWith(os.tmpdir())).toBe(true)
  })

  it("keeps keystore writes in memory under test unless explicitly allowed", async () => {
    delete process.env[TestIsolation.REAL_KEYSTORE_OPT_IN]
    expect(TestIsolation.realKeystoreAllowed()).toBe(false)
    const id = "auth:test-isolation:probe"
    await CredentialKeystore.store(id, "in-memory-only")
    expect(await CredentialKeystore.load(id)).toBe("in-memory-only")
    await CredentialKeystore.remove(id)
    expect(await CredentialKeystore.load(id)).toBeNull()
  })

  it("only reaches the real keystore under test with the explicit opt-in", () => {
    process.env[TestIsolation.REAL_KEYSTORE_OPT_IN] = "1"
    expect(TestIsolation.realKeystoreAllowed()).toBe(true)
  })
})

describe("test isolation seam", () => {
  it("is switched on only by the injected seam, never by NODE_ENV", async () => {
    const { disableTestRuntimeIsolation, enableTestRuntimeIsolation } = await import("../src/testing/seams")
    const savedNodeEnv = process.env.NODE_ENV
    process.env.NODE_ENV = "test"
    disableTestRuntimeIsolation()
    try {
      expect(TestIsolation.isTestRuntime()).toBe(false)
      expect(TestIsolation.realKeystoreAllowed()).toBe(true)
    } finally {
      enableTestRuntimeIsolation()
      if (savedNodeEnv === undefined) delete process.env.NODE_ENV
      else process.env.NODE_ENV = savedNodeEnv
    }
    expect(TestIsolation.isTestRuntime()).toBe(true)
  })
})
