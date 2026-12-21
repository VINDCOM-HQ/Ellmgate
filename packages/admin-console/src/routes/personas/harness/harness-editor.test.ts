import { describe, expect, it, mock } from "bun:test"
import { render } from "svelte/server"
import { AgentHarness } from "@vindcom/platform-core/schemas/agent-harness"
import { registerSvelteSsr } from "../../../../test-support/svelte-ssr.ts"
import { harnessForm } from "./harness-form"

registerSvelteSsr()
mock.module("#lib/stores/toast.svelte.ts", () => ({ addToast: () => {} }))
const { default: HarnessEditor } = await import("./HarnessEditor.svelte")

const SCRIPT = "bun test"
const STORED: AgentHarness.Definition = {
  version: 2,
  workingRules: "Run the checks before you finish.",
  toolSet: ["read", "mcp:github:*"],
  toolGuidance: { read: "Read whole files." },
  delegation: { targets: ["explore"], maxDepth: 1, mode: "read_only", requireScope: true },
  skills: ["code-review"],
  checkScripts: [{ name: "tests", interpreter: "bash", digest: AgentHarness.contentDigest(SCRIPT), content: SCRIPT }],
  triggers: [{ event: "before_finish", action: { kind: "run_script", script: "tests" } }],
  limits: { maxSteps: 80 },
  improvement: { mode: "offer", candidates: 3, spendCeilingUsd: 4 },
  lessons: { enabled: true, maxKept: 10 },
}

function editor(props: Record<string, unknown> = {}): string {
  return render(HarnessEditor, {
    props: {
      form: harnessForm(STORED),
      builtIns: [{ name: "code-review", mode: "subagent", description: "Reviews", harness: { version: 1 } }],
      knownTools: ["read", "grep", "bash"],
      skills: ["code-review"],
      agentNames: ["explore", "code-review"],
      ...props,
    },
  }).body
}

describe("HarnessEditor", () => {
  it("states that a harness only narrows and policy decides", () => {
    expect(editor()).toContain("A harness only narrows. Policy still decides every tool call, sub-agent, script and trigger.")
  })

  it("renders every part of a stored harness", () => {
    const html = editor()
    for (const text of [
      "Run the checks before you finish.",
      "mcp:github:*",
      "Read whole files.",
      'id="harness-delegation-mode"',
      'id="harness-max-depth"',
      'value="1"',
      "code-review",
      'value="tests"',
      AgentHarness.contentDigest(SCRIPT),
      "Before the agent says it is done",
      'value="80"',
      'id="harness-spend-ceiling"',
      'id="harness-max-kept"',
    ]) {
      expect(html).toContain(text)
    }
    expect(html).toMatch(/value="read_only"[^>]*selected/)
  })

  it("says depth counts levels below this persona and sub-agents at once are its own", () => {
    const html = editor()
    expect(html).toContain(">Levels below this persona</label>")
    expect(html).toContain('aria-describedby="harness-max-depth-help"')
    expect(html).toContain(
      "Counted from this persona, not from the top. The engine never goes deeper than 2 levels below the person's own session, and your sub-agent policy can lower that.",
    )
    expect(html).toContain(">Its sub-agents at once</label>")
    expect(html).toContain('aria-describedby="harness-max-parallel-help"')
    expect(html).toContain(
      "How many of this persona's own sub-agents run together. How many run across the whole session comes from your sub-agent policy and what the machine can take.",
    )
  })

  it("offers to start from a built-in harness and copies no scripts or triggers", () => {
    const html = editor()
    expect(html).toContain('id="harness-template"')
    expect(html).toContain("Check scripts and triggers are not copied.")
  })

  it("hides the parts while the persona has no harness of its own", () => {
    const html = editor({ form: harnessForm(null) })
    expect(html).toContain('aria-checked="false"')
    expect(html).not.toContain('id="harness-working-rules"')
  })

  it("explains instead of editing when the persona keeps a built-in name", () => {
    const html = editor({ lockedReason: "code-review is the name of a built-in agent." })
    expect(html).toContain("code-review is the name of a built-in agent.")
    expect(html).not.toContain('id="harness-enabled"')
  })

  it("lists client-side problems once each", () => {
    const issue = { path: "limits.maxSteps", message: "Maximum steps must be a whole number from 1 to 200." }
    const html = editor({ issues: [issue, issue] })
    expect(html.split(issue.message)).toHaveLength(2)
    expect(html).toContain('role="alert"')
  })
})
