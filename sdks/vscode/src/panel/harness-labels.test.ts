import { describe, expect, it } from "bun:test"
import { approvalAsk, displayName, requestLabels } from "./harness-labels"
import checkApproval from "../../../../packages/sdk/contract/v1/fixtures/ApprovalRequest.harness-check.json"
import reviewerQuestion from "../../../../packages/sdk/contract/v1/fixtures/QuestionPrompt.harness-check-sub-agent.json"
import probeQuestion from "../../../../packages/sdk/contract/v1/fixtures/QuestionPrompt.probe.json"
import { zApprovalRequest, zQuestionPrompt } from "@ellmgate-ai/sdk/engine-zod"

describe("requestLabels", () => {
  it("names a check script's ask with the trigger event in words", () => {
    expect(requestLabels({ harnessCheck: { script: "lint", event: "before_finish" } })).toEqual([
      "Harness check `lint` after finishing",
    ])
    expect(requestLabels({ harnessCheck: { script: "tests", event: "file_changed" } })).toEqual([
      "Harness check `tests` after a file changed",
    ])
  })

  it("names a reviewer started by a check and an improvement attempt", () => {
    expect(requestLabels({ harnessCheckSubAgent: { persona: "code-review", event: "check_failed" } })).toEqual([
      "Sub-agent `code-review` started by a harness check after a check failed",
    ])
    expect(requestLabels({ probe: { loopId: "lp_1", index: 2 } })).toEqual(["Improvement attempt 2"])
    expect(requestLabels({ probe: { loopId: "lp_1", index: 0 } })).toEqual(["Improvement base attempt"])
  })

  it("keeps every label the engine sent, probe first", () => {
    expect(requestLabels({
      probe: { loopId: "lp_1", index: 2 },
      harnessCheck: { script: "lint", event: "subagent_finished" },
    })).toEqual(["Improvement attempt 2", "Harness check `lint` after a sub-agent finished"])
    expect(requestLabels({})).toEqual([])
  })

  it("reads the recorded fixtures", () => {
    const approval = zApprovalRequest.parse(checkApproval)
    const reviewer = zQuestionPrompt.parse(reviewerQuestion)
    const probe = zQuestionPrompt.parse(probeQuestion)
    expect(requestLabels(approval)[0]).toStartWith("Harness check `")
    expect(requestLabels(reviewer)[0]).toStartWith("Sub-agent `")
    expect(requestLabels(probe)[0]).toStartWith("Improvement attempt ")
  })
})

describe("displayName", () => {
  it("keeps ordinary names and strips markup, links, controls and hidden characters", () => {
    expect(displayName("code-review")).toBe("code-review")
    expect(displayName("lint.v2_fast")).toBe("lint.v2_fast")
    expect(displayName("[click](command:evil)")).toBe("clickcommandevil")
    expect(displayName("a`b<script>")).toBe("abscript")
    expect(displayName("li‮nt\u0007")).toBe("lint")
    expect(displayName("x".repeat(200))).toHaveLength(64)
    expect(displayName("$$$")).toBe("unnamed")
  })
})

describe("approvalAsk", () => {
  it("leads an approval notification with its labels", () => {
    expect(approvalAsk({ harnessCheck: { script: "lint", event: "before_finish" } }, "run npm test")).toBe(
      "Harness check `lint` after finishing: Ellmgate wants to run npm test.",
    )
    expect(approvalAsk({ agent: "explore" }, "edit a.ts")).toBe("Ellmgate's explore sub-agent wants to edit a.ts.")
    expect(approvalAsk({ agent: "[x](command:y)" }, "edit a.ts")).toBe("Ellmgate's xcommandy sub-agent wants to edit a.ts.")
  })
})
