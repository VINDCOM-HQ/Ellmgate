import { describe, expect, it } from "bun:test"
import { readdirSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"
import { isExcluded, loadEditions } from "./editions"

const REPO_ROOT = join(import.meta.dir, "..", "..")
const WORKFLOWS = ".github/workflows"
const PUBLIC_REPOSITORY = "VINDCOM-HQ/ellmgate"
const MAIN_PUSH_ALLOWED = ["public-release.yml"]

const Trigger = z.union([z.null(), z.object({ branches: z.array(z.string()).optional() }).passthrough()])
const Workflow = z.object({
  on: z.record(z.string(), z.unknown()),
  jobs: z.record(z.string(), z.object({ if: z.string().optional() }).passthrough()),
})

function communityWorkflows(): readonly string[] {
  const excluded = loadEditions(REPO_ROOT).excludePaths
  return readdirSync(join(REPO_ROOT, WORKFLOWS))
    .filter((name) => name.endsWith(".yml") && !name.startsWith("_"))
    .filter((name) => !isExcluded(`${WORKFLOWS}/${name}`, excluded))
}

async function load(name: string): Promise<z.infer<typeof Workflow>> {
  return Workflow.parse(Bun.YAML.parse(await Bun.file(join(REPO_ROOT, WORKFLOWS, name)).text()))
}

function branches(trigger: unknown): readonly string[] | undefined {
  const parsed = Trigger.parse(trigger ?? null)
  return parsed === null ? undefined : parsed.branches
}

describe("CI scope between the private source repository and the public mirror", () => {
  it("runs the full suite only on develop, so a mirror push to main never repeats it", async () => {
    for (const name of communityWorkflows()) {
      const parsed = await load(name)
      if (!("push" in parsed.on) || MAIN_PUSH_ALLOWED.includes(name)) continue
      expect({ name, branches: branches(parsed.on.push) }).toEqual({ name, branches: ["develop"] })
    }
  })

  it("runs no check on pull requests into main, so nothing but the CLA runs on a public pull request", async () => {
    for (const name of communityWorkflows()) {
      const parsed = await load(name)
      if (!("pull_request" in parsed.on)) continue
      expect({ name, branches: branches(parsed.on.pull_request) }).toEqual({ name, branches: ["develop"] })
    }
  })

  it("never lets a workflow run on a public pull request except the CLA check", async () => {
    for (const name of communityWorkflows()) {
      const parsed = await load(name)
      if (!("pull_request_target" in parsed.on)) continue
      expect(name).toBe("cla.yml")
    }
  })

  it("never runs a scheduled job in the public repository", async () => {
    for (const name of communityWorkflows()) {
      const parsed = await load(name)
      if (!("schedule" in parsed.on)) continue
      for (const [job, definition] of Object.entries(parsed.jobs)) {
        if (definition.if === "always()") continue
        expect({ name, job, guarded: definition.if?.includes(`github.repository != '${PUBLIC_REPOSITORY}'`) }).toEqual({
          name,
          job,
          guarded: true,
        })
      }
    }
  })

  it("publishes from the public repository only through the gated public release", async () => {
    const release = await load("public-release.yml")
    expect(branches(release.on.push)).toEqual(["main"])
    expect(JSON.stringify(release.jobs)).toContain(`github.repository == '${PUBLIC_REPOSITORY}'`)
  })
})
