import { describe, expect, it } from "bun:test"
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative } from "node:path"
import { parseEditions } from "../../../scripts/community/editions"
import { groupAllowlists } from "./allowlist"
import { mergeBaselines } from "./baseline"
import { runEngine } from "./engine"
import { editionView } from "./rules/editions"
import { REPO_ROOT, ruleContext, scanFile } from "./testing/helpers"

const OWN_ROOTS = [
  "packages/repo-guard/src",
  "packages/repo-guard/allowlist",
  "packages/repo-guard/baseline",
  "packages/repo-guard/package.json",
  "packages/repo-guard/tsconfig.json",
  "packages/repo-guard/gitleaks.toml",
  ".githooks",
  "guard.config.json",
  "tools.lock.json",
  ".github/workflows/guard.yml",
  ".github/CODEOWNERS",
  ".github/secret_scanning.yml",
  "docs/development/repo-guard.md",
]

function walk(path: string): string[] {
  if (!existsSync(path)) return []
  if (!statSync(path).isDirectory()) return [path]
  return readdirSync(path).flatMap((name) => walk(join(path, name)))
}

function ownFiles(): string[] {
  return OWN_ROOTS.flatMap((root) => walk(join(REPO_ROOT, root))).map((path) =>
    relative(REPO_ROOT, path).replaceAll("\\", "/"),
  )
}

const SELF_SCAN_TIMEOUT_MS = 30_000

describe("the guard's own files", () => {
  it(
    "pass every file rule with no baseline and no allowlist",
    () => {
      const editions = parseEditions(JSON.parse(readFileSync(join(REPO_ROOT, "editions.json"), "utf8")))
      const files = ownFiles().map((path) =>
        scanFile(path, new Uint8Array(readFileSync(join(REPO_ROOT, path))), { status: "existing" }),
      )
      expect(files.length).toBeGreaterThan(20)
      const result = runEngine(files, {
        mode: "repo",
        scope: "community",
        skip: new Set(),
        context: ruleContext({ editions: editionView(editions) }),
        allowlists: groupAllowlists([]),
        baselines: mergeBaselines([]),
      })
      expect(result.findings.map((found) => `${found.path}:${found.line} [${found.rule}] ${found.message}`)).toEqual([])
    },
    SELF_SCAN_TIMEOUT_MS,
  )
})
