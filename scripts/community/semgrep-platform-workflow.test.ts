import { describe, expect, it } from "bun:test"
import { join } from "node:path"
import { z } from "zod"
import { isExcluded, loadEditions } from "./editions"

const REPO_ROOT = join(import.meta.dir, "..", "..")
const WORKFLOW = ".github/workflows/sast.yml"

const StepSchema = z.object({
  name: z.string().optional(),
  if: z.string().optional(),
  uses: z.string().optional(),
  with: z.record(z.string(), z.unknown()).optional(),
  env: z.record(z.string(), z.string()).optional(),
  run: z.string().optional(),
})
const JobSchema = z.object({
  if: z.string().optional(),
  needs: z.union([z.string(), z.array(z.string())]).optional(),
  container: z.object({ image: z.string() }).optional(),
  env: z.record(z.string(), z.string()).optional(),
  steps: z.array(StepSchema).optional(),
})
const WorkflowSchema = z.object({ jobs: z.record(z.string(), JobSchema) })

async function workflow(): Promise<{ readonly text: string; readonly parsed: z.infer<typeof WorkflowSchema> }> {
  const text = await Bun.file(join(REPO_ROOT, WORKFLOW)).text()
  return { text, parsed: WorkflowSchema.parse(Bun.YAML.parse(text)) }
}

describe("Semgrep platform scan", () => {
  it("runs only on VINDCOM-HQ pull requests, leaving full scans to the Semgrep app, and stays out of the required SAST gate", async () => {
    const { parsed } = await workflow()
    const job = parsed.jobs["semgrep-platform"]
    expect(job?.if).toBe("github.repository_owner == 'VINDCOM-HQ' && github.event_name == 'pull_request'")
    expect(parsed.jobs["sast-required"]?.needs).toEqual(["semgrep"])
  })

  it("keeps the app token in the scan step alone and fetches with the read-only job token", async () => {
    const { text, parsed } = await workflow()
    const job = parsed.jobs["semgrep-platform"]
    const scan = job?.steps?.find((step) => step.run?.includes("semgrep ci"))
    expect(job?.env).toEqual({ HAS_SEMGREP_TOKEN: "${{ secrets.SEMGREP_APP_TOKEN != '' }}" })
    expect(scan?.if).toBe("env.HAS_SEMGREP_TOKEN == 'true'")
    expect(scan?.env).toEqual({
      SEMGREP_APP_TOKEN: "${{ secrets.SEMGREP_APP_TOKEN }}",
      FETCH_TOKEN: "${{ github.token }}",
    })
    expect(scan?.run).toContain('semgrep ci --no-suppress-errors "${excludes[@]}"')
    const run = scan?.run ?? ""
    const mask = "printf '::%s::%s\\n' add-mask \"${BASIC}\""
    expect(run).toContain(mask)
    expect(run.indexOf(mask)).toBeLessThan(run.indexOf("GIT_CONFIG_VALUE_0="))
    expect(run).not.toContain("::add-mask::")
    expect(run).toContain('GIT_CONFIG_VALUE_0="AUTHORIZATION: basic ${BASIC}"')
    expect(text.match(/secrets\.SEMGREP_APP_TOKEN/g)?.length).toBe(2)
    expect(text).not.toContain("upload-sarif")
  })

  it("pins the image and checkout and keeps no credentials in the checkout", async () => {
    const { parsed } = await workflow()
    const job = parsed.jobs["semgrep-platform"]
    expect(job?.container?.image).toBe(parsed.jobs.semgrep?.container?.image)
    expect(job?.container?.image).toMatch(/^semgrep\/semgrep:[\d.]+@sha256:[0-9a-f]{64}$/)
    const checkout = job?.steps?.find((step) => step.uses?.startsWith("actions/checkout@"))
    expect(checkout?.uses).toMatch(/@[0-9a-f]{40}$/)
    expect(checkout?.with?.["persist-credentials"]).toBe(false)
  })

  it("leaves test code out of both Semgrep scans and keeps production code in", async () => {
    const { text, parsed } = await workflow()
    const env = z.object({ env: z.record(z.string(), z.string()) }).parse(Bun.YAML.parse(text)).env
    const patterns = (env.SEMGREP_TEST_EXCLUDES ?? "").split(" ")
    for (const pattern of ["*.test.ts", "*.e2e.ts", "*.spec.ts", "*_tests.rs", "test", "tests", "e2e"]) {
      expect(patterns).toContain(pattern)
    }
    expect(
      patterns.some((pattern) => ["src", "*.ts", "*.rs", "packages", "ee", "testing", "fixtures"].includes(pattern)),
    ).toBe(false)
    const scans = [
      parsed.jobs.semgrep?.steps?.find((step) => step.name === "Semgrep scan"),
      parsed.jobs["semgrep-platform"]?.steps?.find((step) => step.run?.includes("semgrep ci")),
    ]
    for (const scan of scans) {
      expect(scan?.run).toContain('read -r -a test_paths <<< "${SEMGREP_TEST_EXCLUDES}"')
      expect(scan?.run).toContain('--exclude "${pattern}"')
    }
  })

  it("reports Semgrep findings without blocking, and still fails on scan errors", async () => {
    const { parsed } = await workflow()
    const steps = parsed.jobs.semgrep?.steps ?? []
    const scan = steps.find((step) => step.name === "Semgrep scan")
    expect(scan?.run).not.toContain("--error")
    expect(scan?.run).toContain("set -euo pipefail")
    const report = steps.find((step) => step.name === "Report Semgrep findings without blocking")
    expect(report?.if).toBe("always()")
    expect(report?.run).toContain("::warning file=")
    expect(report?.run).toContain('replace("%", "%25")')
    expect(report?.run).toContain("GITHUB_STEP_SUMMARY")
  })

  it("has no scheduled scan, leaving ongoing scans to the Semgrep GitHub App", async () => {
    const { text } = await workflow()
    const on = z.object({ on: z.record(z.string(), z.unknown()) }).parse(Bun.YAML.parse(text)).on
    expect(Object.keys(on).sort()).toEqual(["merge_group", "pull_request", "push", "workflow_dispatch"])
  })

  it("ships in the Community tree", () => {
    expect(isExcluded(WORKFLOW, loadEditions(REPO_ROOT).excludePaths)).toBe(false)
  })
})
