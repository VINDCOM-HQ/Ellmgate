import { describe, expect, it } from "bun:test"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { findRawRecursiveRemovalsInFiles, type RawRecursiveRemoval } from "./recursive-remove-scan"

const REPO_ROOT = join(import.meta.dir, "..", "..", "..", "..")
const IGNORED_PREFIXES = [".claude/"]
const SOURCE_SCAN_TIMEOUT_MS = 120_000
const MIN_REASON_LENGTH = 40

type AllowedRemoval = {
  readonly reason: string
  readonly count: number
}

const ALLOWED_RECURSIVE_REMOVALS: Readonly<Record<string, AllowedRemoval>> = {
  "packages/platform-core/src/testing/scratch-dir.ts": {
    reason:
      "The scratch directory helpers themselves: each removal runs only after the marker, temp-root and cwd checks.",
    count: 4,
  },
  "packages/control-conformance/src/engine/launch.ts": {
    reason:
      "Conformance engine profile reset: clears everything but logs inside <state>/engine/<cell>, after checking the state folder is absolute and the profile is exactly two levels below it.",
    count: 1,
  },
  "ee/admin-console-enterprise/src/web-threat-feeds/pack-runner.ts": {
    reason:
      "Runtime worker bundle cleanup: removes the parent of a file it just wrote inside its own mkdtempSync directory.",
    count: 1,
  },
  "sdks/vscode/src/panel/agent-server.ts": {
    reason:
      "Runtime socket cleanup: removes only the mkdtempSync socket directory this panel created, guarded by a truthy check.",
    count: 1,
  },
  "packages/sdk/js/script/build.ts": {
    reason:
      "Build script: chdirs to the package directory resolved from import.meta.url before removing its own dist output.",
    count: 1,
  },
  "packages/sdk/js/script/codegen.ts": {
    reason:
      "Codegen script: removes only the random codegen-staging-<hex> folder it created under node_modules/.cache of the package root resolved from import.meta.url.",
    count: 1,
  },
  "packages/sdk/js/script/codegen-sync.test.ts": {
    reason:
      "Published MIT SDK cannot depend on platform-core; afterEach removes only the mkdtempSync directories this file's tests created.",
    count: 1,
  },
  "packages/sdk/js/src/serve-credential.test.ts": {
    reason:
      "Published MIT SDK cannot depend on platform-core; afterEach removes only the non-empty mkdtempSync directory its beforeEach created.",
    count: 1,
  },
  ".github/actions/install-pinned-tool/install.ts": {
    reason: "CI tool installer: removes only the mkdtempSync work directory it created under the install destination.",
    count: 1,
  },
  "packages/repo-guard/src/bootstrap.ts": {
    reason:
      "Guard tool bootstrap: removes only the random .extract- staging directory it created inside the tool cache.",
    count: 2,
  },
  "packages/repo-guard/src/work-dir.ts": {
    reason:
      "Guard work directory helper: removes only a repo-guard- mkdtempSync directory directly under the OS temp root, after checking both.",
    count: 1,
  },
  "packages/sdk/js/script/codegen-sse.test.ts": {
    reason:
      "Published MIT SDK cannot depend on platform-core; afterEach removes only the mkdtempSync directories its own scratchBundle created.",
    count: 1,
  },
  "packages/sdk/js/script/package-dist.test.ts": {
    reason:
      "Published MIT SDK cannot depend on platform-core; afterEach removes only the sdk-package-dist- mkdtempSync directories its own scratch() created.",
    count: 1,
  },
  "packaging/tools/build-linux.ts": {
    reason:
      "Release packaging tool: the finally block removes only the ellmgate-linux- mkdtemp work directory this run created.",
    count: 1,
  },
  "packages/sdk/js/src/engine-command.test.ts": {
    reason:
      "Published MIT SDK cannot depend on platform-core; the target is a mkdtempSync constant in the same try/finally.",
    count: 1,
  },
}

function repositoryFiles(): string[] {
  const listed = Bun.spawnSync(["git", "ls-files", "--cached", "--others", "--exclude-standard", "-z"], {
    cwd: REPO_ROOT,
    stdout: "pipe",
    stderr: "pipe",
  })
  if (listed.exitCode !== 0) throw new Error(`git ls-files failed: ${listed.stderr.toString()}`)
  return listed.stdout
    .toString()
    .split("\0")
    .filter((file) => file.length > 0 && !IGNORED_PREFIXES.some((prefix) => file.startsWith(prefix)))
}

function countsByFile(hits: readonly RawRecursiveRemoval[]): Record<string, number> {
  return Object.fromEntries(
    [...new Set(hits.map((hit) => hit.file))].map((file) => [file, hits.filter((hit) => hit.file === file).length]),
  )
}

describe.skipIf(!existsSync(join(REPO_ROOT, ".git")))("repository recursive removals", () => {
  it(
    "delete directories only through the scratch directory helpers or an exact, reasoned allowlist entry",
    () => {
      const hits = findRawRecursiveRemovalsInFiles(REPO_ROOT, repositoryFiles())
      const unexpected = hits.filter((hit) => !(hit.file in ALLOWED_RECURSIVE_REMOVALS))
      expect(unexpected.map((hit) => `${hit.file}:${hit.line} ${hit.text}`)).toEqual([])
      const expected = Object.fromEntries(
        Object.entries(ALLOWED_RECURSIVE_REMOVALS)
          .filter(([file]) => existsSync(join(REPO_ROOT, file)))
          .map(([file, allowed]) => [file, allowed.count]),
      )
      expect(countsByFile(hits)).toEqual(expected)
    },
    SOURCE_SCAN_TIMEOUT_MS,
  )

  it("gives every allowlist entry a reason and a positive count", () => {
    for (const [file, allowed] of Object.entries(ALLOWED_RECURSIVE_REMOVALS)) {
      expect(`${file}: ${allowed.reason.trim().length >= MIN_REASON_LENGTH}`).toBe(`${file}: true`)
      expect(`${file}: ${Number.isInteger(allowed.count) && allowed.count > 0}`).toBe(`${file}: true`)
    }
  })
})
