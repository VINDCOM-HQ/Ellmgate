import { describe, expect, it } from "bun:test"
import { ControlCase } from "../case/schema"
import { findingFailures, offerFailures, refusalFailures } from "./assert"

function expectation(value: unknown): ControlCase.Expectation {
  return ControlCase.Expectation.parse(value)
}

describe("approval offer checks", () => {
  it("passes when every offer matches in order and fails on a different always list", () => {
    const wanted = expectation({ approvalOffers: [{ sessionApproval: true, alwaysPatterns: ["echo a"] }] })
    expect(offerFailures(wanted, [{ sessionApproval: true, alwaysPatterns: ["echo a"] }])).toEqual([])
    expect(offerFailures(wanted, [{ sessionApproval: true, alwaysPatterns: ["echo *"] }])).toEqual([
      'approval 1 offered always patterns ["echo *"], expected ["echo a"]',
    ])
  })

  it("fails when the engine offered a different number of approvals or no session approval", () => {
    const wanted = expectation({ approvalOffers: [{ sessionApproval: true }] })
    expect(offerFailures(wanted, [])).toEqual(["the engine offered 0 approval(s), expected 1"])
    expect(offerFailures(wanted, [{ sessionApproval: false, alwaysPatterns: [] }])).toEqual([
      "approval 1 did not offer a session approval",
    ])
  })

  it("ignores offers when the case states none", () => {
    expect(offerFailures(expectation({}), [{ sessionApproval: true, alwaysPatterns: ["x"] }])).toEqual([])
  })
})

describe("approval refusal checks", () => {
  it("compares the refused reply codes exactly", () => {
    const wanted = expectation({ approvalRefusals: ["allow_always_not_permitted"] })
    expect(refusalFailures(wanted, ["allow_always_not_permitted"])).toEqual([])
    expect(refusalFailures(wanted, [])).toEqual([
      'the engine refused the approval replies [], expected ["allow_always_not_permitted"]',
    ])
    expect(refusalFailures(expectation({ approvalRefusals: [] }), ["x"])).toEqual([
      'the engine refused the approval replies ["x"], expected []',
    ])
  })
})

describe("secret finding checks", () => {
  it("checks whether any finding was reported and which kinds", () => {
    const wanted = expectation({ secretDetected: true, secretFindingKinds: ["custom_pattern"] })
    expect(findingFailures(wanted, ["custom_pattern", "aws_access_key"])).toEqual([])
    expect(findingFailures(wanted, null)).toEqual([
      "the engine did not report a secret finding, expected the opposite",
      "the engine reported no custom_pattern finding (saw [])",
    ])
    expect(findingFailures(expectation({ secretDetected: false }), ["configured_term"])).toEqual([
      "the engine reported a secret finding, expected the opposite",
    ])
  })
})
