import { describe, expect, test } from "bun:test"
import {
  buildPolicyUpdate,
  DEFAULT_POLICY_FORM,
  POLICY_CHANGED_ELSEWHERE,
  policyFormFromReply,
  policySaveFailureMessage,
  policyWriteHeaders,
  type WebSearchPolicyForm,
} from "./web-search-policy-form"

const form: WebSearchPolicyForm = {
  mode: "blocklist",
  blockedDomains: ["example.com"],
  blockedCategories: ["gambling"],
  allowedDomains: [],
  enabled: true,
  enforcement: "enforce",
  recordSearchTerms: false,
  allowLocalServices: true,
}

describe("web search policy form", () => {
  test("never sends a search index choice, even when the loaded policy still carries one", () => {
    const loaded = { ...form, searchBackend: "searxng", searxngUrl: "http://searxng.internal:8080" }
    const update = buildPolicyUpdate(loaded)
    expect(update).not.toHaveProperty("searchBackend")
    expect(update).not.toHaveProperty("searxngUrl")
  })

  test("copies the domain lists rather than sharing them", () => {
    const update = buildPolicyUpdate(form)
    expect(update.blockedDomains).toEqual(["example.com"])
    expect(update.blockedDomains).not.toBe(form.blockedDomains)
  })

  test("sends the local services setting either way", () => {
    expect(buildPolicyUpdate(form).allowLocalServices).toBe(true)
    expect(buildPolicyUpdate({ ...form, allowLocalServices: false }).allowLocalServices).toBe(false)
  })
})

describe("web search policy writes", () => {
  test("name the version they replace in If-Match", () => {
    expect(policyWriteHeaders('"abc123"')).toEqual({ "Content-Type": "application/json", "If-Match": '"abc123"' })
  })

  test("send no If-Match when no version was read, so the server refuses the write", () => {
    expect(policyWriteHeaders(null)).toEqual({ "Content-Type": "application/json" })
  })

  test("explain a refusal caused by someone else's change", () => {
    expect(policySaveFailureMessage(412, null, "Failed to save policy.")).toBe(POLICY_CHANGED_ELSEWHERE)
    expect(policySaveFailureMessage(428, null, "Failed to save policy.")).toBe(POLICY_CHANGED_ELSEWHERE)
  })

  test("show the server's message for any other refusal", () => {
    const body = { error: { code: "invalid_request", message: "Mode is not valid", status: 400 } }
    expect(policySaveFailureMessage(400, body, "Failed to save policy.")).toBe("Mode is not valid")
    expect(policySaveFailureMessage(500, null, "Failed to save policy.")).toBe("Failed to save policy.")
  })
})

describe("web search policy replies", () => {
  test("read the saved policy and drop retired search index fields", () => {
    const loaded = policyFormFromReply({ data: { ...form, searchBackend: "searxng", searxngUrl: "http://searxng.internal:8080" } })
    expect(loaded).toEqual(form)
    expect(loaded).not.toHaveProperty("searchBackend")
  })

  test("treat a missing local services setting as on, the default", () => {
    const withoutLocal = Object.fromEntries(Object.entries(form).filter(([key]) => key !== "allowLocalServices"))
    expect(policyFormFromReply({ data: withoutLocal })?.allowLocalServices).toBe(true)
    expect(policyFormFromReply({ data: { ...form, allowLocalServices: false } })?.allowLocalServices).toBe(false)
  })

  test("refuse a malformed reply instead of guessing", () => {
    expect(policyFormFromReply(null)).toBeNull()
    expect(policyFormFromReply({ data: { ...form, mode: "everything" } })).toBeNull()
    expect(policyFormFromReply({ data: { ...form, blockedDomains: "example.com" } })).toBeNull()
  })

  test("start from an enforced, empty blocklist with local services on", () => {
    expect(DEFAULT_POLICY_FORM).toEqual({
      mode: "blocklist",
      blockedDomains: [],
      blockedCategories: [],
      allowedDomains: [],
      enabled: true,
      enforcement: "enforce",
      recordSearchTerms: false,
      allowLocalServices: true,
    })
  })
})
