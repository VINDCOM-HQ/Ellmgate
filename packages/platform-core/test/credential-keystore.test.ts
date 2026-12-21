import { test, expect, describe, beforeEach, afterEach, spyOn } from "bun:test"
import { CredentialKeystore } from "../src/security/credential-keystore"
import { keychainHelperPath } from "../src/security/keychain-helper-client"
import { setKeychainHelperTestSeam } from "../src/testing/seams"
import { TestIsolation } from "../src/security/test-isolation"
import { createScratchDir, removeScratchDir, type ScratchDir } from "../src/testing/scratch-dir"
import fs from "fs/promises"
import path from "path"

function hostHasRealKeychainHelper(): boolean {
  const saved = process.env.ELLMGATE_KEYCHAIN_HELPER
  delete process.env.ELLMGATE_KEYCHAIN_HELPER
  setKeychainHelperTestSeam({ managed: false })
  try {
    return keychainHelperPath() !== null
  } finally {
    setKeychainHelperTestSeam(undefined)
    if (saved === undefined) delete process.env.ELLMGATE_KEYCHAIN_HELPER
    else process.env.ELLMGATE_KEYCHAIN_HELPER = saved
  }
}

const darwinOnly = process.platform === "darwin" && !hostHasRealKeychainHelper() ? describe : describe.skip

darwinOnly("CredentialKeystore (macOS, via signed helper)", () => {
  let scratch: ScratchDir | undefined
  let tmp = ""
  let helperPath: string
  let saved: Record<string, string | undefined>

  async function writeHelper(body: string[]) {
    await fs.writeFile(helperPath, ["#!/usr/bin/env bash", ...body].join("\n"), { mode: 0o755 })
  }

  beforeEach(async () => {
    scratch = await createScratchDir("ellmgate-ks")
    tmp = scratch.path
    helperPath = path.join(tmp, "mock-keychain-helper")
    await writeHelper([
      'd="$MOCK_KEYCHAIN_DIR"; f="$d/$2-$3"',
      'case "$1" in',
      '  store) mkdir -p "$d"; cat > "$f" ;;',
      '  load) if [ -f "$f" ]; then cat "$f"; else exit 4; fi ;;',
      '  delete) rm -f "$f" ;;',
      "  *) exit 2 ;;",
      "esac",
    ])
    saved = {
      ELLMGATE_KEYCHAIN_HELPER: process.env.ELLMGATE_KEYCHAIN_HELPER,
      ELLMGATE_MANAGED_CONFIG_DIR: process.env.ELLMGATE_MANAGED_CONFIG_DIR,
      MOCK_KEYCHAIN_DIR: process.env.MOCK_KEYCHAIN_DIR,
      [TestIsolation.REAL_KEYSTORE_OPT_IN]: process.env[TestIsolation.REAL_KEYSTORE_OPT_IN],
    }
    setKeychainHelperTestSeam({ managed: false })
    process.env.ELLMGATE_KEYCHAIN_HELPER = helperPath
    process.env.ELLMGATE_MANAGED_CONFIG_DIR = tmp
    process.env.MOCK_KEYCHAIN_DIR = path.join(tmp, "items")
    expect(keychainHelperPath()).toBe(helperPath)
    process.env[TestIsolation.REAL_KEYSTORE_OPT_IN] = "1"
  })

  afterEach(async () => {
    setKeychainHelperTestSeam(undefined)
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
    await removeScratchDir(scratch)
    scratch = undefined
  })

  test("store + load + remove round-trip", async () => {
    const id = CredentialKeystore.credentialId("provider", "tenant-1", "openai")
    await CredentialKeystore.store(id, "sk-test-key-123")
    expect(await CredentialKeystore.load(id)).toBe("sk-test-key-123")
    await CredentialKeystore.remove(id)
    expect(await CredentialKeystore.load(id)).toBeNull()
  })

  test("load returns null for a credential that was never stored (not an error)", async () => {
    expect(await CredentialKeystore.load(CredentialKeystore.credentialId("mcp", "t", "srv:headers"))).toBeNull()
  })

  test("FAILS CLOSED: a keychain error throws, not silently null", async () => {
    await writeHelper(["exit 1"])
    await expect(CredentialKeystore.load(CredentialKeystore.credentialId("provider", "t", "openai"))).rejects.toThrow(
      /load.*failed/i,
    )
  })

  test("rejects credential ids with forbidden characters (injection guard)", async () => {
    await expect(CredentialKeystore.store("bad id with spaces", "x")).rejects.toThrow(/forbidden|chars/i)
    await expect(CredentialKeystore.store("ok:tenant.id_-1", "x")).resolves.toBeUndefined()
  })

  test("credentialId is namespaced and sanitised", () => {
    expect(CredentialKeystore.credentialId("provider", "ten ant/1", "open ai")).toBe("provider:ten_ant_1:open_ai")
  })
})

describe("CredentialKeystore.removeStale", () => {
  test("returns the pruned count and writes nothing to stderr, leaving logging to the caller", async () => {
    expect(TestIsolation.realKeystoreAllowed()).toBe(false)
    const errorSpy = spyOn(console, "error").mockImplementation(() => undefined)
    try {
      await CredentialKeystore.store("provider:tenant-a:keep", "kept")
      await CredentialKeystore.store("provider:tenant-a:drop", "dropped")
      const removed = await CredentialKeystore.removeStale(
        new Set(["provider:tenant-a:keep", "provider:tenant-a:drop"]),
        new Set(["provider:tenant-a:keep"]),
      )
      expect(removed).toBe(1)
      expect(await CredentialKeystore.load("provider:tenant-a:drop")).toBeNull()
      expect(await CredentialKeystore.load("provider:tenant-a:keep")).toBe("kept")
      expect(errorSpy).not.toHaveBeenCalled()
    } finally {
      errorSpy.mockRestore()
      await CredentialKeystore.remove("provider:tenant-a:keep")
    }
  })
})
