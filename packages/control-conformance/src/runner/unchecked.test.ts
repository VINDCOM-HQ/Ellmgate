import { describe, expect, it } from "bun:test"
import { ControlCase } from "../case/schema"
import { newScope } from "../case/render"
import type { JournalEntry } from "../upstream/server"
import { journalFailures, outcomeFieldsSet, uncheckedWithoutRequest } from "./assert"

function expectation(value: unknown): ControlCase.Expectation {
  return ControlCase.Expectation.parse(value)
}

function entry(body: string, auxiliary = false): JournalEntry {
  return {
    seq: 1,
    provider: "openai",
    path: "/openai/v1/chat/completions",
    model: "conformance-primary",
    stream: true,
    body,
    status: 200,
    auxiliary,
  }
}

describe("expectations a case without a chat request cannot check", () => {
  it("names every outcome field the expectation sets", () => {
    expect(
      outcomeFieldsSet(
        expectation({ status: [200], upstreamIncludes: ["x"], upstreamRequests: 1, toolsSucceeded: ["bash"] }),
      ),
    ).toEqual(["status", "upstreamRequests", "upstreamIncludes", "toolsSucceeded"])
  })

  it("fails loudly on the fields only a chat request answers instead of skipping them", () => {
    const failures = uncheckedWithoutRequest(
      expectation({ status: [200], replyIncludes: ["x"], upstreamIncludes: ["summary"], upstreamExcludes: ["y"] }),
    )
    expect(failures).toEqual([
      "the case sends no chat request, so nothing can check status, replyIncludes; only mcpCalls, webRequests, engineFiles and the provider journal checks (upstreamRequests, upstreamIncludes, upstreamExcludes) hold without one",
    ])
  })

  it("accepts the checks that hold without a request, the provider journal checks among them", () => {
    expect(
      uncheckedWithoutRequest(
        expectation({
          mcpCalls: [{ tool: "find", times: 0 }],
          webRequests: [{ kind: "search", host: "search", times: 0 }],
          engineFiles: [{ path: "workspace/x.txt", exists: false }],
          upstreamRequests: 2,
          upstreamIncludes: ["summary"],
          upstreamExcludes: ["secret"],
        }),
      ),
    ).toEqual([])
    expect(uncheckedWithoutRequest(expectation({}))).toEqual([])
  })
})

describe("provider journal checks for a case driven by its steps", () => {
  const scope = newScope({})

  it("counts the provider requests the steps caused, leaving auxiliary ones out", () => {
    const journal = [entry("one"), entry("two"), entry("title", true)]
    expect(journalFailures(expectation({ upstreamRequests: 2 }), journal, scope)).toEqual([])
    expect(journalFailures(expectation({ upstreamRequests: 1 }), journal, scope)).toEqual([
      "the provider received 2 request(s), expected 1",
    ])
  })

  it("finds included text in turn requests only and excluded text in every request", () => {
    const journal = [entry("Summarise the conversation so far"), entry("leaked-value", true)]
    expect(journalFailures(expectation({ upstreamIncludes: ["Summarise"] }), journal, scope)).toEqual([])
    expect(journalFailures(expectation({ upstreamIncludes: ["leaked-value"] }), journal, scope)).toEqual([
      'the provider never received "leaked-value"',
    ])
    expect(journalFailures(expectation({ upstreamExcludes: ["leaked-value"] }), journal, scope)).toEqual([
      'the provider received "leaked-value"',
    ])
  })

  it("renders placeholders before it compares", () => {
    const rendered = newScope({})
    rendered.captures.set("marker", "conformance-marker-7")
    expect(
      journalFailures(
        expectation({ upstreamIncludes: ["{{capture:marker}}"] }),
        [entry("carries conformance-marker-7")],
        rendered,
      ),
    ).toEqual([])
  })

  it("checks nothing when the expectation states no journal field", () => {
    expect(journalFailures(expectation({}), [entry("anything")], scope)).toEqual([])
  })
})
