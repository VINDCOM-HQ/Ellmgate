import { afterAll, describe, expect, it } from "bun:test"
import { mkdirSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { createScratchDirSync, removeScratchDirSync, type ScratchDir } from "./scratch-dir"
import { findProductionImportsOfTestingModules, isTestOnlySource } from "./test-only-import-scan"

const WHOLE_REPO_SCAN_TIMEOUT_MS = 60_000
const roots: ScratchDir[] = []

function fixture(files: Readonly<Record<string, string>>): string {
  const scratch = createScratchDirSync("test-only-import-scan")
  roots.push(scratch)
  const root = scratch.path
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), content)
  }
  return root
}

afterAll(() => {
  for (const root of roots) removeScratchDirSync(root)
})

const PACKAGE_IMPORT = 'import { createCertificateAuthority } from "@vindcom/platform-core/testing/test-pki"\n'

describe("isTestOnlySource", () => {
  it("treats test files, test directories, qualification and conformance harnesses and the testing modules as test-only", () => {
    for (const path of [
      "admin-console/src/lib/server/x.test.ts",
      "admin-console/src/lib/server/memory-store.test-support.ts",
      "admin-console/src/lib/server/scratch-postgres.test-fixture.ts",
      "desktop/ui/script/e2e-local.ts",
      "admin-console/e2e/login.e2e.ts",
      "admin-console/src/test-setup.ts",
      "service/test/a.ts",
      "service/qualification/ephemeral-pki.ts",
      "platform-core/src/testing/test-pki.ts",
      "x/tests/helper.ts",
      "x/src/a.spec.ts",
      "control-conformance/src/engine/machine-session.ts",
    ]) {
      expect(`${path}:${isTestOnlySource(path)}`).toBe(`${path}:true`)
    }
  })

  it("treats ordinary source as production", () => {
    for (const path of [
      "admin-console/src/lib/server/auth.ts",
      "admin-console/src/routes/+page.svelte",
      "platform-core/src/security/encryption.ts",
      "service/src/courier/server.ts",
      "admin-console/src/lib/testing-utils.ts",
      "admin-console/src/lib/server/e2e-wiki-fixture.ts",
      "admin-console/scripts/e2e-scratch-db.ts",
      "desktop/ui/script/e2e-engine.ts",
      "x/scripts/e2e-anything.ts",
      "desktop/ui/script/build.ts",
      "admin-console/src/lib/server/control-conformance/x.ts",
    ]) {
      expect(`${path}:${isTestOnlySource(path)}`).toBe(`${path}:false`)
    }
  })
})

describe("findProductionImportsOfTestingModules", () => {
  it("flags production source that imports a platform-core testing module by package path", () => {
    const root = fixture({
      "admin-console/src/lib/server/bad.ts": PACKAGE_IMPORT,
      "admin-console/src/routes/+page.svelte": `<script lang="ts">\n${PACKAGE_IMPORT}</script>\n`,
      "service/src/lazy.ts": 'const pki = await import("@vindcom/platform-core/testing/test-pki")\n',
    })
    expect(findProductionImportsOfTestingModules(root).map((hit) => `${hit.file}:${hit.line}`)).toEqual([
      "admin-console/src/lib/server/bad.ts:1",
      "admin-console/src/routes/+page.svelte:2",
      "service/src/lazy.ts:1",
    ])
  })

  it("flags platform-core production source that reaches the testing modules relatively", () => {
    const root = fixture({ "platform-core/src/security/bad.ts": 'export * from "../testing/test-pki"\n' })
    expect(findProductionImportsOfTestingModules(root).map((hit) => hit.file)).toEqual([
      "platform-core/src/security/bad.ts",
    ])
  })

  it("allows tests, qualification harnesses and unrelated testing paths", () => {
    const root = fixture({
      "admin-console/src/lib/server/x.test.ts": PACKAGE_IMPORT,
      "service/qualification/ephemeral-pki.ts": PACKAGE_IMPORT,
      "service/test/a.test.ts": PACKAGE_IMPORT,
      "platform-core/src/security/x.test.ts": 'import { validFor } from "../testing/test-pki"\n',
      "admin-console/src/lib/server/ok.ts": 'import { thing } from "$lib/testing/fixtures"\n',
      "node_modules/pkg/index.ts": PACKAGE_IMPORT,
    })
    expect(findProductionImportsOfTestingModules(root)).toEqual([])
  })
})

describe("no production source imports a platform-core testing module", () => {
  it(
    "keeps test PKI and test scanners out of every package's production code",
    () => {
      const packagesRoot = join(import.meta.dir, "..", "..", "..")
      expect(findProductionImportsOfTestingModules(packagesRoot)).toEqual([])
    },
    WHOLE_REPO_SCAN_TIMEOUT_MS,
  )
})
