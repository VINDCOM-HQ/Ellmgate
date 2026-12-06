import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"
import { semgrepTestExcludes } from "./test-files"
import { REPO_ROOT } from "./testing/helpers"

const StepSchema = z.object({
  name: z.string().optional(),
  uses: z.string().optional(),
  if: z.string().optional(),
  run: z.string().optional(),
  "continue-on-error": z.unknown().optional(),
})

const JobSchema = z.object({
  needs: z.array(z.string()).optional(),
  "continue-on-error": z.unknown().optional(),
  steps: z.array(StepSchema).optional(),
})

const WorkflowSchema = z.object({
  env: z.record(z.string(), z.string()),
  jobs: z.record(z.string(), JobSchema),
})

type Step = z.infer<typeof StepSchema>

function workflow(name: string) {
  const text = readFileSync(join(REPO_ROOT, ".github/workflows", name), "utf8")
  return WorkflowSchema.parse(Bun.YAML.parse(text))
}

const guard = workflow("guard.yml")

function steps(job: string): readonly Step[] {
  return guard.jobs[job]?.steps ?? []
}

function stepRunning(job: string, fragment: string): { readonly step: Step; readonly index: number } {
  const all = steps(job)
  const index = all.findIndex((step) => step.run?.includes(fragment) === true)
  const step = all[index]
  if (step === undefined) throw new Error(`${job} has no step running ${fragment}`)
  return { step, index }
}

const LOOSENING = [
  "--exclude-paths",
  "--exclude-detectors",
  "--include-detectors",
  "--results=verified ",
  "--only-verified",
]

describe("guard.yml applies the secret policy", () => {
  it("collects every verified and unknown TruffleHog result of the new commits as JSON", () => {
    const { step } = stepRunning("trufflehog", "docker run")
    const run = step.run ?? ""
    expect(run).toContain('"$TRUFFLEHOG_IMAGE"')
    expect(run).toContain('--results=verified,unknown --json --no-update > "$RUNNER_TEMP/trufflehog.jsonl"')
    expect(run).toContain('--since-commit "$base"')
    for (const loosening of LOOSENING) expect(run).not.toContain(loosening)
    expect(guard.env.TRUFFLEHOG_IMAGE).toMatch(
      /^ghcr\.io\/trufflesecurity\/trufflehog:\d+\.\d+\.\d+@sha256:[0-9a-f]{64}$/,
    )
  })

  it("fails the TruffleHog job through an unconditional policy step after the scan", () => {
    const scan = stepRunning("trufflehog", "docker run")
    const policy = stepRunning("trufflehog", "guard trufflehog-report")
    expect(policy.index).toBeGreaterThan(scan.index)
    expect(policy.step.run).toBe(
      'bun run guard trufflehog-report --input "$RUNNER_TEMP/trufflehog.jsonl" --label "TruffleHog, new commits"',
    )
    expect(policy.step.if).toBeUndefined()
    const install = stepRunning("trufflehog", "bun install")
    expect(install.index).toBeGreaterThan(scan.index)
    expect(install.index).toBeLessThan(policy.index)
  })

  it("runs the gitleaks range, tree and Community export scans under the policy", () => {
    expect(stepRunning("gitleaks", "guard secrets --range").step.run).toContain(
      'bun run guard secrets --range "${base}..HEAD" --ci',
    )
    expect(stepRunning("gitleaks", "guard secrets --tree").step.run).toBe("bun run guard secrets --tree HEAD --ci")
    expect(stepRunning("community-static", "guard secrets --tree").step.run).toBe(
      'bun run guard secrets --tree :index --ci --root "$RUNNER_TEMP/community"',
    )
  })

  it("lets no secret job or step continue on error, and requires both secret jobs", () => {
    for (const job of ["trufflehog", "gitleaks", "community-static"]) {
      expect(guard.jobs[job]?.["continue-on-error"]).toBeUndefined()
      for (const step of steps(job)) expect(step["continue-on-error"]).toBeUndefined()
    }
    expect(guard.jobs["guard-required"]?.needs).toEqual(
      expect.arrayContaining(["trufflehog", "gitleaks", "community-static"]),
    )
  })
})

describe("one test-file definition", () => {
  it("is the one Semgrep excludes", () => {
    expect(workflow("sast.yml").env.SEMGREP_TEST_EXCLUDES).toBe(semgrepTestExcludes())
  })
})
