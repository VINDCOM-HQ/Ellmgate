import { describe, expect, it } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"

const REPO_ROOT = join(import.meta.dir, "..", "..")
const WORKFLOWS = join(REPO_ROOT, ".github", "workflows")
const ACTIONS = join(REPO_ROOT, ".github", "actions")
const GHAS_ACTIONS = ["github/codeql-action/", "actions/dependency-review-action@"] as const

const DepsSchema = z.object({
  jobs: z.record(z.string(), z.object({ needs: z.union([z.string(), z.array(z.string())]).optional() })),
})

function workflowFiles(): readonly string[] {
  const workflows = readdirSync(WORKFLOWS)
    .filter((name) => /\.ya?ml$/.test(name))
    .map((name) => join(WORKFLOWS, name))
  const actions = readdirSync(ACTIONS).flatMap((name) =>
    ["action.yml", "action.yaml"].map((file) => join(ACTIONS, name, file)),
  )
  return [...workflows, ...actions.filter((file) => Bun.file(file).size > 0)]
}

describe("No GitHub Advanced Security in CI", () => {
  it("uses no CodeQL, dependency review or SARIF upload action and asks for no security-events permission", () => {
    const offenders = workflowFiles().flatMap((file) => {
      const text = readFileSync(file, "utf8")
      const actions = GHAS_ACTIONS.filter((action) => text.includes(action))
      const permission = /security-events:\s*write/.test(text) ? ["security-events: write"] : []
      return [...actions, ...permission].map((what) => `${file.slice(REPO_ROOT.length + 1)}: ${what}`)
    })
    expect(offenders).toEqual([])
  })

  it("keeps bun audit, cargo deny, osv-scanner and the release age check behind deps-required", () => {
    const deps = DepsSchema.parse(Bun.YAML.parse(readFileSync(join(WORKFLOWS, "deps.yml"), "utf8")))
    expect(Object.keys(deps.jobs).sort()).toEqual(
      ["bun-audit", "cargo-deny", "deps-required", "osv-scanner", "release-age"].sort(),
    )
    expect(deps.jobs["deps-required"]?.needs).toEqual(["bun-audit", "cargo-deny", "osv-scanner", "release-age"])
  })
})
