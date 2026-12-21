import { describe, expect, it } from "bun:test"
import { AgentHarness } from "@vindcom/platform-core/schemas/agent-harness"
import { PersonaInput } from "#lib/server/persona-input.ts"
import { emptyCheckScript, emptyTrigger, harnessForm, harnessFromForm, issueMessage, nextVersion } from "./harness-form"

const LINT = "npm run lint\n"

const STORED: AgentHarness.Definition = {
  version: 3,
  workingRules: "Run the checks before you finish.",
  toolSet: ["read", "grep", "mcp:github:*"],
  toolGuidance: { read: "Read whole files." },
  delegation: { targets: ["explore"], maxDepth: 1, maxParallel: 3, mode: "read_only", requireScope: true },
  skills: ["code-review"],
  checkScripts: [{ name: "lint", interpreter: "sh", digest: AgentHarness.contentDigest(LINT), content: LINT }],
  triggers: [
    { event: "before_finish", action: { kind: "run_script", script: "lint" } },
    { event: "check_failed", action: { kind: "delegate_check", persona: "code-review", prompt: "Look again." } },
    { event: "file_changed", action: { kind: "remind", text: "Run the tests." } },
  ],
  limits: { maxSteps: 120, wallTimeMinutes: 45, maxRetries: 2 },
  improvement: { mode: "offer", candidates: 3, spendCeilingUsd: 5 },
  lessons: { enabled: true, maxKept: 10 },
}

const built = (form: ReturnType<typeof harnessForm>, baseline: AgentHarness.Definition | null = null) => {
  const result = harnessFromForm(form, baseline)
  if (!result.ok) throw new Error(JSON.stringify(result.issues))
  return result.harness
}

describe("harness form", () => {
  it("round-trips every part of a stored harness and keeps its version when nothing changed", () => {
    const form = harnessForm(STORED)
    expect(form.enabled).toBe(true)
    expect(built(form, STORED)).toEqual(STORED)
    expect(nextVersion(STORED, form)).toBe(3)
  })

  it("raises the version when the harness changes", () => {
    const form = { ...harnessForm(STORED), workingRules: "Be brief." }
    expect(built(form, STORED)?.version).toBe(4)
  })

  it("starts a new persona without a harness, and a fresh harness at version 1 with only what was set", () => {
    const form = harnessForm(null)
    expect(form.enabled).toBe(false)
    expect(built(form)).toBeNull()
    expect(built({ ...form, enabled: true, workingRules: "Ask before large changes." })).toEqual({
      version: 1,
      workingRules: "Ask before large changes.",
    })
  })

  it("computes each check script digest from its content, never from typed input", () => {
    const form = { ...harnessForm(null), enabled: true, checkScripts: [{ ...emptyCheckScript(), name: "tests", content: "bun test" }] }
    expect(built(form)?.checkScripts?.[0]?.digest).toBe(AgentHarness.contentDigest("bun test"))
  })

  it("leaves the tool set and delegation targets out unless they are limited", () => {
    const form = { ...harnessForm(STORED), toolSetLimited: false, delegationTargetsLimited: false }
    const harness = built(form, STORED)
    expect(harness?.toolSet).toBeUndefined()
    expect(harness?.delegation?.targets).toBeUndefined()
    expect({ ...harnessForm(null), enabled: true, toolSetLimited: true, toolSet: [] }.toolSet).toEqual([])
  })

  it("produces only harnesses the server schema accepts", () => {
    const harness = built(harnessForm(STORED), STORED)
    expect(PersonaInput.Harness.safeParse(harness).success).toBe(true)
  })

  it.each([
    ["a step limit over 200", { maxSteps: "500" }, "limits.maxSteps"],
    ["a depth over the engine ceiling", { delegationSet: true, maxDepth: "3" }, "delegation.maxDepth"],
    ["a wildcard tool set", { toolSetLimited: true, toolSet: ["*"] }, "toolSet.0"],
    ["a spend ceiling of zero", { improvementMode: "offer" as const, spendCeilingUsd: "0" }, "improvement.spendCeilingUsd"],
    ["a non-numeric limit", { wallTimeMinutes: "soon" }, "limits.wallTimeMinutes"],
    ["a check script name with spaces", { checkScripts: [{ name: "my lint", interpreter: "sh" as const, content: "x" }] }, "checkScripts.0.name"],
    ["a trigger with a reminder over 500 characters", { triggers: [{ ...emptyTrigger(), text: "x".repeat(501) }] }, "triggers.0.action.text"],
  ])("refuses %s on the client, as the server would", (_label, change, path) => {
    const result = harnessFromForm({ ...harnessForm(null), enabled: true, ...change }, null)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.issues.map((issue) => issue.path)).toContain(path)
  })

  it("explains each refused field in plain words", () => {
    expect(issueMessage(["limits", "maxSteps"])).toBe("Maximum steps must be a whole number from 1 to 200.")
    expect(issueMessage(["checkScripts", "0", "name"])).toContain("lowercase letters, digits and hyphens")
    expect(issueMessage(["unknown"])).toBe("Check the harness settings.")
  })
})
