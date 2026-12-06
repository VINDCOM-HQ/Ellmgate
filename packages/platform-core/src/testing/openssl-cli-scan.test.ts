import { afterAll, describe, expect, it } from "bun:test"
import { mkdirSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { OPENSSL_CLI_SCAN_SELF_TEST, findOpensslCliSpawns } from "./openssl-cli-scan"
import { createScratchDirSync, removeScratchDirSync, type ScratchDir } from "./scratch-dir"

const roots: ScratchDir[] = []

function fixture(files: Readonly<Record<string, string>>): string {
  const scratch = createScratchDirSync("openssl-cli-scan")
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

describe("findOpensslCliSpawns", () => {
  it("finds the spawn forms the test suites used", () => {
    const root = fixture({
      "a.test.ts": 'Bun.spawnSync(["openssl", "x509", "-in", path])\n',
      "nested/b.ts": 'execFileSync("openssl", ["req", "-x509"])\n',
      "c.ts": "const r = await $`openssl genrsa 2048`\n",
      "d.ts": 'execSync("openssl rand -hex 32")\n',
      "e.ts": "execSync(`openssl x509 -in ${path}`)\n",
      "f.sh": "#!/bin/sh\nset -e\nopenssl req -new\n",
      "g.sh": 'SERIAL="$(openssl x509 -noout -serial)"\n',
      "h.ts": "spawn('openssl', ['version'])\n",
    })
    expect(findOpensslCliSpawns(root).map((hit) => `${hit.file}:${hit.line}`)).toEqual([
      "a.test.ts:1",
      "c.ts:1",
      "d.ts:1",
      "e.ts:1",
      "f.sh:3",
      "g.sh:1",
      "h.ts:1",
      "nested/b.ts:1",
    ])
  })

  it("ignores prose that merely names the tool and code that does not spawn it", () => {
    const root = fixture({
      "message.ts": 'throw new Error("Encryption key too short. Generate with: openssl rand -hex 32")\n',
      "notes.md": "Run openssl x509 -text to inspect\n",
      "variable.ts": "const opensslVersion = process.versions.openssl\n",
    })
    expect(findOpensslCliSpawns(root)).toEqual([])
  })

  it("skips dependency and build output directories", () => {
    const root = fixture({
      "node_modules/pkg/index.js": 'spawn("openssl")\n',
      ".svelte-kit/output/x.js": 'spawn("openssl")\n',
      "dist/x.js": 'spawn("openssl")\n',
      "target/x.sh": "openssl version\n",
    })
    expect(findOpensslCliSpawns(root)).toEqual([])
  })

  it("honours an explicit exclusion list of POSIX relative paths", () => {
    const root = fixture({ "keep.ts": 'spawn("openssl")\n', "skip/me.ts": 'spawn("openssl")\n' })
    expect(findOpensslCliSpawns(root, { exclude: ["skip/me.ts"] }).map((hit) => hit.file)).toEqual(["keep.ts"])
  })
})

describe("platform-core spawns no openssl CLI", () => {
  it("has no openssl CLI spawn outside this scanner's own fixtures", () => {
    const packageRoot = join(import.meta.dir, "..", "..")
    expect(OPENSSL_CLI_SCAN_SELF_TEST).toBe("src/testing/openssl-cli-scan.test.ts")
    expect(findOpensslCliSpawns(packageRoot, { exclude: [OPENSSL_CLI_SCAN_SELF_TEST] })).toEqual([])
  })
})
