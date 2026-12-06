import { describe, it, expect } from "bun:test"
import {
  CONTENT_FILTER_POLICY_TYPE,
  contentFilterFormProblem,
  contentFilterFormRules,
  contentFilterPayloadRules,
  policyTypeChangeProblem,
  formatContentFilterSummary,
  isContentFilterType,
} from "./content-filter-form"

describe("isContentFilterType", () => {
  it("recognises only the content-filter policy type", () => {
    expect(CONTENT_FILTER_POLICY_TYPE).toBe("content_filter")
    expect(isContentFilterType("content_filter")).toBe(true)
    expect(isContentFilterType("tool")).toBe(false)
    expect(isContentFilterType("Content-Filter")).toBe(false)
  })
})

describe("contentFilterFormRules", () => {
  it("returns [] for anything that is not an array", () => {
    expect(contentFilterFormRules(null)).toEqual([])
    expect(contentFilterFormRules(undefined)).toEqual([])
    expect(contentFilterFormRules({ pattern: "x" })).toEqual([])
  })

  it("keeps the stored pattern and reason of each rule", () => {
    expect(contentFilterFormRules([{ pattern: "secret\\s+key", reason: "Credentials" }, { pattern: "ssn" }])).toEqual([
      { pattern: "secret\\s+key", reason: "Credentials" },
      { pattern: "ssn", reason: "" },
    ])
  })

  it("keeps a malformed stored rule as an empty row so it is never dropped unseen", () => {
    expect(contentFilterFormRules([{ pattern: 42, reason: 7 }, "raw", null])).toEqual([
      { pattern: "", reason: "" },
      { pattern: "", reason: "" },
      { pattern: "", reason: "" },
    ])
  })
})

describe("contentFilterPayloadRules", () => {
  it("sends pattern and reason, omitting a blank reason", () => {
    expect(
      contentFilterPayloadRules([
        { pattern: "secret", reason: "Credentials" },
        { pattern: "ssn", reason: "   " },
      ]),
    ).toEqual([{ pattern: "secret", reason: "Credentials" }, { pattern: "ssn" }])
  })

  it("keeps every row in order and never trims inside the pattern", () => {
    expect(
      contentFilterPayloadRules([
        { pattern: "a", reason: "" },
        { pattern: " a b ", reason: "" },
      ]),
    ).toEqual([{ pattern: "a" }, { pattern: " a b " }])
  })
})

describe("contentFilterFormProblem", () => {
  it("accepts rows that all have a pattern", () => {
    expect(contentFilterFormProblem([])).toBeNull()
    expect(contentFilterFormProblem([{ pattern: "x", reason: "" }])).toBeNull()
  })

  it("names the first row with a blank pattern, counting rows as the admin sees them", () => {
    expect(
      contentFilterFormProblem([
        { pattern: "x", reason: "" },
        { pattern: "  ", reason: "why" },
        { pattern: "", reason: "" },
      ]),
    ).toBe("Rule 2: enter a pattern or remove the row")
  })
})

describe("policyTypeChangeProblem", () => {
  it("allows switching within the permission types or keeping the type", () => {
    expect(policyTypeChangeProblem("tool", "file", 3)).toBeNull()
    expect(policyTypeChangeProblem("content_filter", "content_filter", 3)).toBeNull()
  })

  it("allows switching family when the stored policy has no rules to lose", () => {
    expect(policyTypeChangeProblem("tool", "content_filter", 0)).toBeNull()
  })

  it("refuses switching between content-filter and permission types when rules would be discarded", () => {
    expect(policyTypeChangeProblem("tool", "content_filter", 2)).toMatch(/discard/)
    expect(policyTypeChangeProblem("content_filter", "custom", 1)).toMatch(/discard/)
  })
})

describe("policyTypeChangeProblem for attachment policies", () => {
  it("refuses switching to or from the attachment type when rules would be discarded", () => {
    expect(policyTypeChangeProblem("attachment", "tool", 1)).toBe(
      "Changing to or from an attachment policy would discard its rules. Create a new policy instead.",
    )
    expect(policyTypeChangeProblem("content_filter", "attachment", 2)).toMatch(/attachment policy/)
    expect(policyTypeChangeProblem("tool", "attachment", 0)).toBeNull()
    expect(policyTypeChangeProblem("attachment", "attachment", 1)).toBeNull()
  })
})

describe("formatContentFilterSummary", () => {
  it("counts blocking patterns", () => {
    expect(formatContentFilterSummary([])).toBe("No rules")
    expect(formatContentFilterSummary(null)).toBe("No rules")
    expect(formatContentFilterSummary([{ pattern: "a" }])).toBe("1 blocking pattern")
    expect(formatContentFilterSummary([{ pattern: "a" }, { pattern: "b" }])).toBe("2 blocking patterns")
  })
})
