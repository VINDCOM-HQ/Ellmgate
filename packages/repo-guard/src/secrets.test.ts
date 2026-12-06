import { afterEach, describe, expect, it, spyOn } from "bun:test"
import { randomBytes } from "node:crypto"
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import {
  createScratchDirSync,
  removeScratchDirSync,
  type ScratchDir,
} from "../../platform-core/src/testing/scratch-dir"
import { sha256File } from "./bootstrap"
import { main } from "./cli"
import { preCommit } from "./modes/hooks"
import {
  expectedGitleaks,
  hashSecret,
  runSecretScan,
  ScannerUnavailableError,
  verifyScanner,
  type ScannerBinary,
} from "./secrets"
import { newFingerprints } from "./secrets-baseline"
import { REPO_ROOT } from "./testing/helpers"
import { createTempRepo, withTempEnv, type TempRepo } from "./testing/temp-repo.test-support"
import { CACHE_ENV, currentPlatform, defaultCacheRoot, loadToolsLock } from "./tools-lock"
import { loadWorkspace } from "./workspace"

const cleanups: (() => void)[] = []

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
})

function scratch(): ScratchDir {
  const dir = createScratchDirSync("repo-guard-secrets")
  cleanups.push(() => removeScratchDirSync(dir))
  return dir
}

const GUARD_FILES = ["guard.config.json", "tools.lock.json", "packages/repo-guard/gitleaks.toml"]

function guardedRepo(): TempRepo {
  const repo = createTempRepo("repo-guard-secrets-repo")
  cleanups.push(repo.dispose)
  for (const file of GUARD_FILES) {
    mkdirSync(dirname(join(repo.path, file)), { recursive: true })
    copyFileSync(join(REPO_ROOT, file), join(repo.path, file))
  }
  repo.write("README.md", "hello\n")
  repo.git(["add", "."])
  repo.commit("chore: init")
  return repo
}

function fakeIntegrationKey(): string {
  return ["igk", randomBytes(48).toString("base64url")].join("_")
}

function pinnedOrInstalledGitleaks(): ScannerBinary | null {
  const platform = currentPlatform()
  if (platform !== null) {
    const pinned = expectedGitleaks(loadToolsLock(REPO_ROOT), defaultCacheRoot(), platform)
    if (existsSync(pinned.path)) return pinned
  }
  const onPath = Bun.which("gitleaks")
  return onPath ? { path: onPath, sha256: sha256File(onPath) } : null
}

const scanner = pinnedOrInstalledGitleaks()

describe("scanner verification", () => {
  it("fails closed with the bootstrap hint when the binary is missing", () => {
    const binary = { path: join(scratch().path, "missing", "gitleaks"), sha256: "0".repeat(64) }
    expect(() => verifyScanner(binary)).toThrow(ScannerUnavailableError)
    expect(() => verifyScanner(binary)).toThrow("guard:bootstrap")
  })

  it("fails closed when the binary hash does not match the pin", () => {
    const path = join(scratch().path, "gitleaks")
    writeFileSync(path, "not the pinned binary")
    expect(() => verifyScanner({ path, sha256: "0".repeat(64) })).toThrow("does not match the pinned SHA-256")
  })

  it("exits non-zero from the CLI when the cache is empty or tampered", async () => {
    const repo = guardedRepo()
    const cache = scratch().path
    const missing = await withTempEnv({ [CACHE_ENV]: cache }, () => main(["secrets", "--staged", "--root", repo.path]))
    expect(missing).not.toBe(0)
    const platform = currentPlatform()
    if (platform === null) return
    const expected = expectedGitleaks(loadToolsLock(repo.path), cache, platform)
    mkdirSync(dirname(expected.path), { recursive: true })
    writeFileSync(expected.path, "tampered")
    const tampered = await withTempEnv({ [CACHE_ENV]: cache }, () => main(["secrets", "--staged", "--root", repo.path]))
    expect(tampered).not.toBe(0)
  })
})

describe.skipIf(scanner === null)("gitleaks on staged content", () => {
  const configPath = "packages/repo-guard/gitleaks.toml"

  it("blocks a staged fake key", () => {
    const repo = guardedRepo()
    const key = fakeIntegrationKey()
    repo.write("src/config.ts", `export const key = "${key}"\n`)
    repo.git(["add", "src/config.ts"])
    const result = runSecretScan(scanner as ScannerBinary, { kind: "staged" }, { repoRoot: repo.path, configPath })
    expect(result.hits.map((hit) => [hit.rule, hit.file, hit.line])).toEqual([
      ["ellmgate-integration-key", "src/config.ts", 1],
    ])
    expect(result.hits[0]?.sha256).toBe(hashSecret(key))
    expect(JSON.stringify(result)).not.toContain(key)
  })

  it("blocks staged licence keys with the ELLM prefix and the legacy IRB prefix", () => {
    const repo = guardedRepo()
    const body = randomBytes(24).toString("base64url")
    const signature = randomBytes(48).toString("base64url")
    repo.write(
      "src/keys.ts",
      `export const a = "ELLM-ENTERPRISE-${body}.${signature}"\nexport const b = "IRB-COMMUNITY-${body}.${signature}"\n`,
    )
    repo.git(["add", "src/keys.ts"])
    const result = runSecretScan(scanner as ScannerBinary, { kind: "staged" }, { repoRoot: repo.path, configPath })
    expect(result.hits.map((hit) => [hit.rule, hit.line])).toEqual([
      ["ellmgate-licence-key", 1],
      ["ellmgate-licence-key", 2],
    ])
  })

  it("lets the hashed baseline accept a reviewed synthetic value but not a replacement", () => {
    const repo = guardedRepo()
    const key = fakeIntegrationKey()
    repo.write("src/config.ts", `export const key = "${key}"\n`)
    repo.git(["add", "src/config.ts"])
    const known = [{ rule: "ellmgate-integration-key", file: "src/config.ts", sha256: hashSecret(key) }]
    const first = runSecretScan(scanner as ScannerBinary, { kind: "staged" }, { repoRoot: repo.path, configPath })
    expect(newFingerprints(first.hits, known)).toEqual([])
    repo.write("src/config.ts", `export const key = "${fakeIntegrationKey()}"\n`)
    repo.git(["add", "src/config.ts"])
    const second = runSecretScan(scanner as ScannerBinary, { kind: "staged" }, { repoRoot: repo.path, configPath })
    expect(newFingerprints(second.hits, known)).toHaveLength(1)
  })

  it("does not scan a key that exists only in the working tree", () => {
    const repo = guardedRepo()
    repo.write("src/config.ts", "export const key = process.env.KEY\n")
    repo.git(["add", "src/config.ts"])
    repo.write("src/config.ts", `export const key = "${fakeIntegrationKey()}"\n`)
    const result = runSecretScan(scanner as ScannerBinary, { kind: "staged" }, { repoRoot: repo.path, configPath })
    expect(result.hits).toEqual([])
  })

  it("scans commit messages from stdin", () => {
    const repo = guardedRepo()
    const message = `feat: x\n\nkey ${fakeIntegrationKey()}\n`
    const result = runSecretScan(
      scanner as ScannerBinary,
      { kind: "stdin", text: message },
      { repoRoot: repo.path, configPath },
    )
    expect(result.hits.map((hit) => hit.file)).toEqual(["<commit message>"])
  })
})

describe("hashed secrets baseline", () => {
  it("reports only fingerprints that are not baselined", () => {
    const known = { rule: "generic-api-key", file: "a.ts", sha256: "a".repeat(64) }
    const replaced = { ...known, sha256: "b".repeat(64) }
    expect(newFingerprints([known, replaced], [known])).toEqual([replaced])
  })
})

function pinnedGitleaksInstalled(): boolean {
  const platform = currentPlatform()
  return platform !== null && existsSync(expectedGitleaks(loadToolsLock(REPO_ROOT), defaultCacheRoot(), platform).path)
}

describe.skipIf(!pinnedGitleaksInstalled())("gitleaks in CI under the secret policy", () => {
  async function ciRun(args: readonly string[]) {
    const summary = join(scratch().path, "summary.md")
    const out: string[] = []
    const stdout = spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
      out.push(typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk))
      return true
    })
    try {
      const code = await withTempEnv({ GITHUB_STEP_SUMMARY: summary }, () => main([...args]))
      return { code, text: out.join(""), summary: existsSync(summary) ? readFileSync(summary, "utf8") : "" }
    } finally {
      stdout.mockRestore()
    }
  }

  function repoWith(files: Readonly<Record<string, string>>): { repo: TempRepo; base: string } {
    const repo = guardedRepo()
    const base = repo.git(["rev-parse", "HEAD"]).trim()
    for (const [path, content] of Object.entries(files)) repo.write(path, content)
    repo.git(["add", "."])
    repo.commit("test: add keys")
    return { repo, base }
  }

  it("reports a new finding in a test file and passes the tree and range scans", async () => {
    const key = fakeIntegrationKey()
    const { repo, base } = repoWith({ "src/config.test.ts": `export const key = "${key}"\n` })
    const tree = await ciRun(["secrets", "--tree", "HEAD", "--ci", "--root", repo.path])
    expect(tree.code).toBe(0)
    expect(tree.text).toContain("::warning file=src/config.test.ts,line=1,title=gitleaks ellmgate-integration-key::")
    expect(tree.summary).toContain("#### Reported only (test files)")
    const range = await ciRun(["secrets", "--range", `${base}..HEAD`, "--ci", "--root", repo.path])
    expect(range.code).toBe(0)
    expect(range.text).toContain("::warning file=src/config.test.ts,line=1")
    expect(range.text).toContain("in commit ")
    for (const run of [tree, range]) {
      expect(run.text).not.toContain(key)
      expect(run.summary).not.toContain(key)
    }
  })

  it("fails a new finding in real code in the tree and range scans", async () => {
    const { repo, base } = repoWith({
      "src/config.ts": `export const key = "${fakeIntegrationKey()}"\n`,
      "test/fixtures/keys.json": `{ "key": "${fakeIntegrationKey()}" }\n`,
    })
    const tree = await ciRun(["secrets", "--tree", "HEAD", "--ci", "--root", repo.path])
    expect(tree.code).toBe(1)
    expect(tree.text).toContain("::error file=src/config.ts,line=1")
    expect(tree.text).toContain("::warning file=test/fixtures/keys.json,line=1")
    const range = await ciRun(["secrets", "--range", `${base}..HEAD`, "--ci", "--root", repo.path])
    expect(range.code).toBe(1)
    expect(range.summary).toContain("#### Failing")
  })

  it("stays strict without --ci, as the hooks are, test files included", async () => {
    const { repo, base } = repoWith({ "src/config.test.ts": `export const key = "${fakeIntegrationKey()}"\n` })
    expect(await main(["secrets", "--tree", "HEAD", "--root", repo.path])).toBe(1)
    expect(await main(["secrets", "--range", `${base}..HEAD`, "--root", repo.path])).toBe(1)
    repo.write("src/other.test.ts", `export const key = "${fakeIntegrationKey()}"\n`)
    repo.git(["add", "src/other.test.ts"])
    expect(await main(["secrets", "--staged", "--root", repo.path])).toBe(1)
    expect(preCommit(loadWorkspace(repo.path), {})).toBe(1)
  })

  it("still accepts a baselined value in CI", async () => {
    const { repo } = repoWith({ "src/config.ts": `export const key = "${fakeIntegrationKey()}"\n` })
    expect(await main(["secrets", "--tree", "HEAD", "--write-baseline", "--root", repo.path])).toBe(0)
    const tree = await ciRun(["secrets", "--tree", "HEAD", "--ci", "--root", repo.path])
    expect(tree.code).toBe(0)
    expect(tree.text).not.toContain("::")
  })
})
