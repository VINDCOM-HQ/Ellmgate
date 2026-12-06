import { describe, expect, test } from "bun:test"
import {
  CONTENT_FILTER_PROMPT_MAX_LENGTH,
  UNSUPPORTED_SYNTAX_MESSAGE,
  contentFilterRulesProblem,
  evaluateContentFilters,
  type SkippedContentFilterRule,
} from "./content-filter-rules.ts"

const POLICY_ID = "11110000-0000-4000-8000-0000000000c1"

function policy(rules: unknown, overrides: Record<string, unknown> = {}) {
  return { id: POLICY_ID, type: "content_filter", rules, ...overrides }
}

function evaluate(rules: unknown, prompt: string, skipped: SkippedContentFilterRule[] = []) {
  return evaluateContentFilters([policy(rules)], prompt, (rule) => skipped.push(rule))
}

describe("the whole prompt is scanned", () => {
  test("a rule that matches only text after the first 10,000 characters denies", () => {
    const prompt = `${"x".repeat(10_000)} please exfiltrate the list`
    expect(evaluate([{ pattern: "exfiltrate", reason: "blocked" }], prompt)).toEqual({ allow: false })
  })

  test("a rule that matches only the final characters of a maximum-size prompt denies", () => {
    const prompt = `${"x".repeat(CONTENT_FILTER_PROMPT_MAX_LENGTH - 6)}secret`
    expect(prompt.length).toBe(2_000_000)
    expect(evaluate([{ pattern: "SECRET", reason: "blocked" }], prompt)).toEqual({ allow: false })
  })

  test("a prompt no rule matches is allowed", () => {
    expect(evaluate([{ pattern: "exfiltrate" }], "hello")).toBeNull()
  })

  test("a matching rule without a reason denies", () => {
    expect(evaluate([{ pattern: "hello" }], "hello")).toEqual({ allow: false })
  })

  test("a denial never carries the rule's stored reason text", () => {
    expect(evaluate([{ pattern: "hello", reason: "Internal note: project Falcon" }], "hello")).toEqual({
      allow: false,
    })
  })

  test("only content-filter policies are evaluated", () => {
    const denied = evaluateContentFilters([policy([{ pattern: "hello" }], { type: "tool" })], "hello", () => undefined)
    expect(denied).toBeNull()
  })
})

describe("matching runs in linear time", () => {
  test("a catastrophic-backtracking pattern over a 1,000,000 character prompt finishes quickly", () => {
    const prompt = `${"a".repeat(1_000_000)}!`
    const started = performance.now()
    const denied = evaluate([{ pattern: "(a+)+$", reason: "blocked" }], prompt)
    const elapsed = performance.now() - started
    expect(denied).toBeNull()
    expect(elapsed).toBeLessThan(2_000)
  })
})

describe("case-insensitive Unicode semantics match the previous engine", () => {
  test.each([
    ["ÉCOLE", "an école"],
    ["secret", "SeCrEt"],
    [String.raw`café`, "CAFÉ"],
    [String.raw`\u{1F600}`, "smile \u{1F600}"],
    [String.raw`^.$`, "\u{1F600}"],
    [String.raw`secret\s+project`, "secret project"],
    [String.raw`secret\s+project`, "secret　project"],
    [String.raw`[\s]x`, " x"],
    [String.raw`\p{Lu}{3}`, "ÀÉÎ"],
    ["k", "K"],
  ])("%s matches %s", (pattern, prompt) => {
    expect(evaluate([{ pattern, reason: "blocked" }], prompt)).toEqual({ allow: false })
  })

  test.each([
    [String.raw`a\Sb`, "a b"],
    [String.raw`\\u00e9`, "é"],
    ["^secret$", "a secret here"],
  ])("%s does not match %s", (pattern, prompt) => {
    expect(evaluate([{ pattern }], prompt)).toBeNull()
  })

  test(String.raw`an escaped backslash before u stays literal`, () => {
    expect(evaluate([{ pattern: String.raw`\\u00e9`, reason: "blocked" }], String.raw`é`)).toEqual({ allow: false })
  })
})

describe("rules RE2 cannot run", () => {
  test("are skipped at evaluation and reported by policy and rule position only", () => {
    const skipped: SkippedContentFilterRule[] = []
    const denied = evaluate(
      [
        { pattern: "secret(?=s)", reason: "lookahead" },
        { pattern: "secret", reason: "plain" },
      ],
      "secrets",
      skipped,
    )
    expect(denied).toEqual({ allow: false })
    expect(skipped).toEqual([{ policyId: POLICY_ID, ruleIndex: 0 }])
    expect(JSON.stringify(skipped)).not.toContain("secrets")
  })

  test("a rule without a string pattern is ignored at evaluation", () => {
    const skipped: SkippedContentFilterRule[] = []
    expect(evaluate([{ reason: "no pattern" }, "not a rule", null], "anything", skipped)).toBeNull()
    expect(skipped).toEqual([])
  })
})

describe("save-time validation", () => {
  test.each([
    ["lookahead", "a(?=b)"],
    ["negative lookahead", "a(?!b)"],
    ["lookbehind", "(?<=a)b"],
    ["negative lookbehind", "(?<!a)b"],
    ["numbered backreference", String.raw`(a)\1`],
    ["named backreference", String.raw`(?<n>a)\k<n>`],
  ])("rejects a %s with the unsupported-feature message", (_label, pattern) => {
    const problem = contentFilterRulesProblem([{ pattern: "fine" }, { pattern, reason: "x" }])
    expect(problem).toBe(`Rule 2: ${UNSUPPORTED_SYNTAX_MESSAGE}`)
    expect(UNSUPPORTED_SYNTAX_MESSAGE).toBe(
      "lookahead/lookbehind and backreferences are not supported; rewrite the rule without them",
    )
  })

  test("rejects a malformed pattern with the engine's description", () => {
    expect(contentFilterRulesProblem([{ pattern: "[" }])).toBe(
      "Rule 1: the pattern is not a valid regular expression (missing closing ])",
    )
  })

  test.each([
    [[{ reason: "missing pattern" }]],
    [[{ pattern: "" }]],
    [[{ pattern: 42 }]],
    [[{ pattern: "x", reason: 7 }]],
  ])("rejects a rule shape the evaluator cannot use: %j", (rules) => {
    expect(contentFilterRulesProblem(rules)).toStartWith("Rule 1: ")
  })

  test("accepts rules RE2 can compile, including JavaScript Unicode escapes", () => {
    expect(
      contentFilterRulesProblem([
        { pattern: "exfiltrate", reason: "blocked" },
        { pattern: String.raw`café|\u{1F600}` },
        { pattern: String.raw`(?<word>secret)\s+\w+` },
      ]),
    ).toBeNull()
  })
})
