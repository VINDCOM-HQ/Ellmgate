import { describe, expect, it, beforeEach, afterEach } from "bun:test"
import fs from "node:fs/promises"
import fsSync from "node:fs"
import path from "node:path"
import { z } from "zod"
import {
  keychainHelperPath,
  keychainHelperCandidates,
  keychainHelperPolicy,
  helperStore,
  helperLoad,
  requirementCheckArgs,
  designatedRequirement,
  helperFileIdentity,
  verifyHelperIntegrity,
  MACOS_PACKAGE_HELPER_PATH,
  HELPER_SIGN_IDENTIFIER,
  RELEASE_TEAM_ID,
} from "./keychain-helper-client"
import { createScratchDir, removeScratchDir, type ScratchDir } from "../testing/scratch-dir"
import { setKeychainHelperTestSeam } from "../testing/seams"

const ParityFixture = z.object({
  helperIdentifier: z.string(),
  releaseTeamId: z.string().regex(/^[A-Z0-9]{10}$/),
  designatedRequirement: z.string(),
})

const parityFixture = ParityFixture.parse(
  JSON.parse(
    fsSync.readFileSync(
      path.join(import.meta.dir, "../../test/fixtures/keychain-helper/designated-requirement.json"),
      "utf-8",
    ),
  ),
)

describe("keychain-helper-client release signature pin", () => {
  let savedTeam: string | undefined

  beforeEach(() => {
    savedTeam = process.env.ELLMGATE_KEYCHAIN_HELPER_TEAM_ID
  })

  afterEach(() => {
    if (savedTeam === undefined) delete process.env.ELLMGATE_KEYCHAIN_HELPER_TEAM_ID
    else process.env.ELLMGATE_KEYCHAIN_HELPER_TEAM_ID = savedTeam
  })

  it("pins the same release team and identifier as the Rust verifier", () => {
    expect(RELEASE_TEAM_ID).toBe(parityFixture.releaseTeamId)
    expect(HELPER_SIGN_IDENTIFIER).toBe(parityFixture.helperIdentifier)
    expect(designatedRequirement()).toBe(parityFixture.designatedRequirement)
  })

  it("requires a Developer ID leaf from the release team rather than any Developer ID", () => {
    const requirement = designatedRequirement()
    expect(requirement).toContain('certificate leaf[subject.OU] = "5KNVDF7A39"')
    expect(requirement).toContain("certificate leaf[field.1.2.840.113635.100.6.1.13]")
  })

  it("cannot be re-pinned to another team from the environment", () => {
    process.env.ELLMGATE_KEYCHAIN_HELPER_TEAM_ID = "ZZZZZZZZZZ"
    expect(designatedRequirement()).toBe(parityFixture.designatedRequirement)
    expect(designatedRequirement()).not.toContain("ZZZZZZZZZZ")
  })
})

const MOCK_HELPER_BODY = [
  "#!/usr/bin/env bash",
  'd="$MOCK_KEYCHAIN_DIR"; f="$d/$2-$3"',
  'case "$1" in',
  '  store) mkdir -p "$d"; cat > "$f" ;;',
  '  load) if [ -f "$f" ]; then cat "$f"; else exit 4; fi ;;',
  '  delete) rm -f "$f" ;;',
  "  *) exit 2 ;;",
  "esac",
].join("\n")

const ENV_KEYS = ["ELLMGATE_KEYCHAIN_HELPER", "ELLMGATE_MANAGED_CONFIG_DIR", "MOCK_KEYCHAIN_DIR"] as const

function hostHasRealKeychainHelper(): boolean {
  const saved = process.env.ELLMGATE_KEYCHAIN_HELPER
  delete process.env.ELLMGATE_KEYCHAIN_HELPER
  try {
    return keychainHelperPath() !== null
  } finally {
    if (saved === undefined) delete process.env.ELLMGATE_KEYCHAIN_HELPER
    else process.env.ELLMGATE_KEYCHAIN_HELPER = saved
  }
}

const canIsolateHelper = !hostHasRealKeychainHelper()
const itOnDarwin = process.platform === "darwin" ? it : it.skip
const itOffDarwin = process.platform === "darwin" ? it.skip : it
const integrityVerification = canIsolateHelper && process.platform !== "win32" ? describe : describe.skip

integrityVerification("keychain-helper-client integrity verification", () => {
  let scratch: ScratchDir | undefined
  let tmp = ""
  let helperPath: string
  let saved: Record<string, string | undefined>

  beforeEach(async () => {
    scratch = await createScratchDir("ellmgate-khc")
    tmp = scratch.path
    helperPath = path.join(tmp, "mock-keychain-helper")
    await fs.writeFile(helperPath, MOCK_HELPER_BODY, { mode: 0o755 })

    saved = {}
    for (const k of ENV_KEYS) saved[k] = process.env[k]

    setKeychainHelperTestSeam({ managed: false })
    process.env.ELLMGATE_KEYCHAIN_HELPER = helperPath
    process.env.MOCK_KEYCHAIN_DIR = path.join(tmp, "items")
  })

  afterEach(async () => {
    setKeychainHelperTestSeam(undefined)
    for (const k of ENV_KEYS) {
      const v = saved[k]
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
    await removeScratchDir(scratch)
    scratch = undefined
  })

  it("resolves the env-override helper in unmanaged mode (dev/CI path preserved)", () => {
    expect(keychainHelperPath()).toBe(helperPath)
  })

  it("round-trips a secret through a legitimate 0755 helper (functionality preserved)", async () => {
    await helperStore("svc", "acct", "top-secret-cek")
    expect(await helperLoad("svc", "acct")).toBe("top-secret-cek")
  })

  it("BLOCKS a group/world-writable helper — closes 'drop a trojan beside the binary'", async () => {
    await fs.chmod(helperPath, 0o777)
    await expect(helperStore("svc", "acct", "cek")).rejects.toThrow(/group\/world-writable/)
    await expect(helperLoad("svc", "acct")).rejects.toThrow(/group\/world-writable/)
  })

  it("BLOCKS a world-writable (0757) helper", async () => {
    await fs.chmod(helperPath, 0o757)
    await expect(helperStore("svc", "acct", "cek")).rejects.toThrow(/integrity check failed/)
  })

  it("IGNORES the env override in managed mode (poisoned env cannot redirect the CEK)", async () => {
    setKeychainHelperTestSeam({ managed: true })
    expect(keychainHelperPath()).toBeNull()
    await expect(helperStore("svc", "acct", "cek")).rejects.toThrow(/keychain helper not found/)
  })

  itOffDarwin("refuses every managed helper off macOS, as the Rust client does", async () => {
    setKeychainHelperTestSeam({ managed: true, trustedOwnerUid: process.getuid?.() ?? 0 })
    expect(() => verifyHelperIntegrity(fsSync.realpathSync(helperPath))).toThrow(/only on macOS/)
  })

  itOnDarwin("refuses a helper not owned by the trusted owner on a managed host", async () => {
    const uid = process.getuid?.() ?? 0
    setKeychainHelperTestSeam({ managed: true, trustedOwnerUid: uid + 1 })
    expect(() => verifyHelperIntegrity(fsSync.realpathSync(helperPath))).toThrow(/untrusted/)
  })

  itOnDarwin("refuses a managed helper that is a symbolic link", async () => {
    setKeychainHelperTestSeam({ managed: true, trustedOwnerUid: process.getuid?.() ?? 0 })
    const link = path.join(fsSync.realpathSync(tmp), "linked-helper")
    await fs.symlink(fsSync.realpathSync(helperPath), link)
    expect(() => verifyHelperIntegrity(link)).toThrow(/symbolic link/)
  })

  itOnDarwin("refuses a managed helper hardlinked into a folder other users can write", async () => {
    setKeychainHelperTestSeam({ managed: true, trustedOwnerUid: process.getuid?.() ?? 0 })
    const open = path.join(fsSync.realpathSync(tmp), "open")
    await fs.mkdir(open)
    const linked = path.join(open, "ellmgate-keychain-helper")
    await fs.link(fsSync.realpathSync(helperPath), linked)
    await fs.chmod(open, 0o777)
    try {
      expect(() => verifyHelperIntegrity(linked)).toThrow(/writable by group or other users/)
    } finally {
      await fs.chmod(open, 0o755)
    }
  })

  itOnDarwin("refuses a managed helper swapped for a writable file after it was verified", async () => {
    setKeychainHelperTestSeam({ managed: true, trustedOwnerUid: process.getuid?.() ?? 0 })
    const real = fsSync.realpathSync(helperPath)
    const replacement = path.join(fsSync.realpathSync(tmp), "replacement")
    await fs.writeFile(replacement, MOCK_HELPER_BODY)
    await fs.chmod(replacement, 0o777)
    await fs.rename(replacement, real)
    expect(() => verifyHelperIntegrity(real)).toThrow(/writable by group or other users/)
  })

  it("accepts a helper owned by the current user on an unmanaged host", () => {
    const uid = process.getuid?.() ?? 0
    setKeychainHelperTestSeam({ managed: false, trustedOwnerUid: uid + 1 })
    expect(() => verifyHelperIntegrity(helperPath)).not.toThrow()
  })

  it("re-verifies after the binary is replaced (cache keyed by path+mtime+size)", async () => {
    await helperStore("svc", "acct", "v1")
    expect(await helperLoad("svc", "acct")).toBe("v1")
    await fs.writeFile(helperPath, MOCK_HELPER_BODY + "\n# tampered\n")
    await fs.chmod(helperPath, 0o766)
    await expect(helperLoad("svc", "acct")).rejects.toThrow(/integrity check failed/)
  })
})

const helperPolicy = canIsolateHelper ? describe : describe.skip

helperPolicy("keychain-helper-client resolution policy", () => {
  let scratch: ScratchDir | undefined
  let overridePath = ""
  let saved: Record<string, string | undefined>

  beforeEach(async () => {
    scratch = await createScratchDir("ellmgate-khc-policy")
    overridePath = path.join(scratch.path, "override-helper")
    saved = {}
    for (const k of ENV_KEYS) saved[k] = process.env[k]
    setKeychainHelperTestSeam({ managed: false })
    process.env.ELLMGATE_KEYCHAIN_HELPER = overridePath
  })

  afterEach(async () => {
    setKeychainHelperTestSeam(undefined)
    for (const k of ENV_KEYS) {
      const v = saved[k]
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
    await removeScratchDir(scratch)
    scratch = undefined
  })

  const markManaged = () => setKeychainHelperTestSeam({ managed: true })
  const repoCandidate = (candidates: string[]) =>
    candidates.some((candidate) => candidate.split(path.sep).join("/").includes("keychain-helper/dist/"))

  it("rejects the env override and keeps the signature gate on a managed host", async () => {
    await markManaged()
    expect(keychainHelperPolicy()).toEqual({
      managed: true,
      allowEnvOverride: false,
      allowRepoHelper: false,
      requireSignature: true,
    })
    expect(keychainHelperCandidates()).not.toContain(overridePath)
  })

  it("never offers the repository build of the helper on a managed host", async () => {
    await markManaged()
    expect(repoCandidate(keychainHelperCandidates())).toBe(false)
  })

  it("offers the env override and the repository build on an unmanaged host", () => {
    expect(keychainHelperPolicy()).toEqual({
      managed: false,
      allowEnvOverride: true,
      allowRepoHelper: true,
      requireSignature: false,
    })
    const candidates = keychainHelperCandidates()
    expect(candidates).toContain(overridePath)
    expect(repoCandidate(candidates)).toBe(true)
  })
})

const darwinManaged = process.platform === "darwin" && canIsolateHelper ? describe : describe.skip

darwinManaged("keychain-helper-client codesign gate (managed, darwin)", () => {
  let scratch: ScratchDir | undefined
  let tmp = ""
  let helperPath: string
  let saved: Record<string, string | undefined>

  beforeEach(async () => {
    scratch = await createScratchDir("ellmgate-khc-cs")
    tmp = scratch.path
    helperPath = path.join(tmp, "mock-keychain-helper")
    await fs.writeFile(helperPath, MOCK_HELPER_BODY, { mode: 0o755 })

    saved = {}
    for (const k of ENV_KEYS) saved[k] = process.env[k]
    setKeychainHelperTestSeam({ managed: true })
    process.env.ELLMGATE_KEYCHAIN_HELPER = helperPath
    process.env.MOCK_KEYCHAIN_DIR = path.join(tmp, "items")
  })

  afterEach(async () => {
    setKeychainHelperTestSeam(undefined)
    for (const k of ENV_KEYS) {
      const v = saved[k]
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
    await removeScratchDir(scratch)
    scratch = undefined
  })

  it("never pipes the CEK to the poisoned env override in managed mode (fails closed)", async () => {
    expect(keychainHelperPath()).toBeNull()
    await expect(helperStore("svc", "acct", "cek")).rejects.toThrow(/keychain helper not found/)
  })

  it("resolves codesign via the absolute /usr/bin path (CWE-426)", () => {
    expect(fsSync.existsSync("/usr/bin/codesign")).toBe(true)
  })

  it("passes the Designated Requirement as a single -R=<text> token, never a bare -R arg", () => {
    const requirement = 'identifier "com.vindcom.ellmgate.keychain-helper" and anchor apple generic'
    const args = requirementCheckArgs(requirement, "/path/to/helper")
    expect(args).toEqual(["--verify", `-R=${requirement}`, "--", "/path/to/helper"])
    expect(args).not.toContain("-R")
    expect(args).not.toContain(requirement)
  })
})

describe("keychain-helper-client managed-host detection", () => {
  let scratch: ScratchDir | undefined
  let savedManagedDir: string | undefined
  let savedHome: string | undefined

  beforeEach(async () => {
    scratch = await createScratchDir("ellmgate-khc-detect")
    savedManagedDir = process.env.ELLMGATE_MANAGED_CONFIG_DIR
    savedHome = process.env.HOME
    setKeychainHelperTestSeam(undefined)
  })

  afterEach(async () => {
    if (savedManagedDir === undefined) delete process.env.ELLMGATE_MANAGED_CONFIG_DIR
    else process.env.ELLMGATE_MANAGED_CONFIG_DIR = savedManagedDir
    if (savedHome === undefined) delete process.env.HOME
    else process.env.HOME = savedHome
    setKeychainHelperTestSeam(undefined)
    await removeScratchDir(scratch)
    scratch = undefined
  })

  it("treats every install as managed whatever the environment says", () => {
    const scratchPath = scratch?.path ?? ""
    process.env.ELLMGATE_MANAGED_CONFIG_DIR = path.join(scratchPath, "nonexistent")
    process.env.HOME = scratchPath
    expect(keychainHelperPolicy()).toEqual({
      managed: true,
      allowEnvOverride: false,
      allowRepoHelper: false,
      requireSignature: true,
    })
  })

  it("keeps the unmanaged development mode only through the injected test seam", () => {
    setKeychainHelperTestSeam({ managed: false })
    expect(keychainHelperPolicy().managed).toBe(false)
    setKeychainHelperTestSeam(undefined)
    expect(keychainHelperPolicy().managed).toBe(true)
  })

  it("changes the helper identity when the file is rewritten in place with its size and mtime restored", async () => {
    const scratchPath = scratch?.path ?? ""
    const helper = path.join(scratchPath, "identity-helper")
    await fs.writeFile(helper, MOCK_HELPER_BODY, { mode: 0o755 })
    const original = fsSync.statSync(helper)
    const before = helperFileIdentity(helper)
    await new Promise((resolve) => setTimeout(resolve, 20))
    const handle = await fs.open(helper, "r+")
    await handle.write(Buffer.alloc(original.size, 0x23), 0, original.size, 0)
    await handle.close()
    fsSync.utimesSync(helper, original.atimeMs / 1000, original.mtimeMs / 1000)
    const forged = fsSync.statSync(helper)
    expect(forged.size).toBe(original.size)
    expect(Math.abs(forged.mtimeMs - original.mtimeMs)).toBeLessThan(1)
    expect(helperFileIdentity(helper)).not.toBe(before)
  })
})

describe("keychain-helper-client package install location", () => {
  afterEach(() => setKeychainHelperTestSeam(undefined))

  it("looks for the helper only where the Ellmgate package installs it on macOS", () => {
    expect(MACOS_PACKAGE_HELPER_PATH).toBe("/Library/Application Support/ellmgate/bin/ellmgate-keychain-helper")
  })

  it("offers that one location and nothing else on a managed host", () => {
    setKeychainHelperTestSeam({ managed: true })
    expect(keychainHelperCandidates()).toEqual(process.platform === "darwin" ? [MACOS_PACKAGE_HELPER_PATH] : [])
  })

  it("never offers a helper beside the running executable on a managed host", () => {
    setKeychainHelperTestSeam({ managed: true })
    const besideExecutable = path.join(path.dirname(process.execPath), "ellmgate-keychain-helper")
    expect(keychainHelperCandidates()).not.toContain(besideExecutable)
  })
})

describe("keychain-helper-client off macOS", () => {
  let scratch: ScratchDir | undefined

  beforeEach(async () => {
    scratch = await createScratchDir("ellmgate-khc-platform")
  })

  afterEach(async () => {
    setKeychainHelperTestSeam(undefined)
    await removeScratchDir(scratch)
    scratch = undefined
  })

  itOffDarwin("fails closed in managed mode whatever helper it is given", async () => {
    setKeychainHelperTestSeam({ managed: true })
    const helper = path.join(scratch?.path ?? "", "ellmgate-keychain-helper")
    await fs.writeFile(helper, MOCK_HELPER_BODY, { mode: 0o755 })
    expect(() => verifyHelperIntegrity(helper)).toThrow(/only on macOS/)
  })
})
