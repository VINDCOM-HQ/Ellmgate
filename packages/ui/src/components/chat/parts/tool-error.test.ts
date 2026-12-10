import { describe, expect, test } from "bun:test"
import { ORGANISATION_REFUSAL_TEXT } from "@ellmgate-ai/sdk/refusal-text"
import { strings as en } from "../../../locales/en"
import { strings as de } from "../../../locales/de"
import { fillTemplate, type KitStrings } from "../../../providers/kit-strings"
import { deniedText, describeToolError } from "./tool-error-view"

const kitStrings = (catalogue: Readonly<Record<keyof typeof en, string>>, locale: string): KitStrings => ({
  locale: () => locale,
  t: (key, params) => fillTemplate(catalogue[key], params),
})

const WEB_RULE = "This organisation's web access policy does not permit example.test (category: gambling)."
const SHELL_RULE = `Your organisation's policy does not allow running commands "rm *".`

describe("describeToolError", () => {
  test("splits a short leading title from the message", () => {
    expect(describeToolError({ message: "Error: File not found: /tmp/x: missing", failure: "error" })).toEqual({
      kind: "titled",
      title: "File not found",
      message: "/tmp/x: missing",
    })
  })

  test("keeps long errors as plain text", () => {
    const long = "Something went badly wrong while reading the requested file from disk"
    expect(describeToolError({ message: long, failure: "error" })).toEqual({ kind: "plain", message: long })
  })

  test("reads a denial from its failure code, never from the text", () => {
    expect(describeToolError({ message: "Organisation Policy Denial", failure: "error" }).kind).not.toBe("denied")
    expect(
      describeToolError({
        message: "The user rejected permission to use this specific tool call with the following feedback: use B",
        failure: "permission_rejected",
        feedback: "use approach B",
      }),
    ).toEqual({ kind: "denied", label: "rejected", refusal: "rejected", reason: "use approach B" })
    expect(
      describeToolError({
        message: "Blocked by this agent's permissions: edit is not allowed.",
        failure: "permission_denied",
        refusalSource: "agent",
      }),
    ).toEqual({
      kind: "denied",
      label: "blocked",
      refusal: "policy",
      reason: "Blocked by this agent's permissions: edit is not allowed.",
    })
    expect(describeToolError({ message: "The user dismissed this question", failure: "question_dismissed" })).toEqual({
      kind: "denied",
      label: "blocked",
      refusal: "dismissed",
    })
  })

  test("shows an organisation refusal without its rule and keeps the rule only as policy detail", () => {
    expect(
      describeToolError({
        message: ORGANISATION_REFUSAL_TEXT,
        failure: "policy_denied",
        refusalSource: "organisation",
        policyDetail: WEB_RULE,
      }),
    ).toEqual({ kind: "denied", label: "blocked", refusal: "organisation", policyDetail: WEB_RULE })
    expect(
      describeToolError({
        message: ORGANISATION_REFUSAL_TEXT,
        failure: "permission_denied",
        refusalSource: "organisation",
      }),
    ).toEqual({ kind: "denied", label: "blocked", refusal: "organisation" })
  })

  test("treats a stored refusal with no source as organisation policy and drops its message", () => {
    for (const failure of ["policy_denied", "permission_denied"] as const) {
      expect(describeToolError({ message: SHELL_RULE, failure })).toEqual({
        kind: "denied",
        label: "blocked",
        refusal: "organisation",
      })
    }
  })

  test("keeps a hostile reason as capped plain text", () => {
    const view = describeToolError({
      message: `\u001b[31m<img src=x onerror=alert(1)>\u001b[0m\u0007 ${"x".repeat(5_000)}`,
      failure: "permission_denied",
      refusalSource: "built_in",
    })
    const reason = view.kind === "denied" ? (view.reason ?? "") : ""
    expect(reason.startsWith("<img src=x onerror=alert(1)> x")).toBe(true)
    expect(reason.includes("\u001b")).toBe(false)
    expect(reason.endsWith("…")).toBe(true)
  })

  test("keeps a hostile policy detail as capped plain text", () => {
    const view = describeToolError({
      message: ORGANISATION_REFUSAL_TEXT,
      failure: "policy_denied",
      refusalSource: "organisation",
      policyDetail: `\u001b]8;;https://evil.test\u0007<b>x</b>\u001b]8;;\u0007 ${"y".repeat(5_000)}`,
    })
    const detail = view.kind === "denied" ? (view.policyDetail ?? "") : ""
    expect(detail.startsWith("<b>x</b> y")).toBe(true)
    expect(detail.includes("\u001b")).toBe(false)
    expect(detail.includes("evil.test")).toBe(false)
    expect(detail.endsWith("…")).toBe(true)
  })
})

describe("deniedText", () => {
  test("names who stopped the call and why, from the kit strings", () => {
    const english = kitStrings(en, "en")
    expect(deniedText({ kind: "denied", label: "blocked", refusal: "policy", reason: "Not here" }, english)).toEqual({
      title: "Blocked by policy",
      detail: "Reason: Not here",
    })
    expect(deniedText({ kind: "denied", label: "rejected", refusal: "rejected", reason: "use B" }, english)).toEqual({
      title: "Rejected by you",
      detail: "Your reason: use B",
    })
    expect(deniedText({ kind: "denied", label: "rejected", refusal: "rejected" }, english)).toEqual({
      title: "Rejected by you",
      detail: "",
    })
    expect(deniedText({ kind: "denied", label: "blocked", refusal: "dismissed" }, english)).toEqual({
      title: "Dismissed",
      detail: "",
    })
  })

  test("gives an organisation refusal the plain title, no reason line, and the rule only as policy detail", () => {
    const english = kitStrings(en, "en")
    expect(
      deniedText({ kind: "denied", label: "blocked", refusal: "organisation", policyDetail: WEB_RULE }, english),
    ).toEqual({ title: "Blocked by your organisation's policy", detail: "", policyDetail: WEB_RULE })
    expect(deniedText({ kind: "denied", label: "blocked", refusal: "organisation" }, english)).toEqual({
      title: "Blocked by your organisation's policy",
      detail: "",
    })
    expect(en["kit.tool.refusal.detailLabel"]).toBe("Policy details")
  })

  test("never carries policy detail for a refusal that is not organisation policy", () => {
    const english = kitStrings(en, "en")
    const text = deniedText(
      { kind: "denied", label: "blocked", refusal: "policy", reason: "Not here", policyDetail: WEB_RULE },
      english,
    )
    expect(text).toEqual({ title: "Blocked by policy", detail: "Reason: Not here" })
  })

  test("names an organisation refusal in the active language", () => {
    const german = kitStrings(de, "de")
    const text = deniedText({ kind: "denied", label: "blocked", refusal: "organisation" }, german)
    expect(text.title).toBe(de["kit.tool.refusal.organisation"])
    expect(text.title).not.toBe(en["kit.tool.refusal.organisation"])
  })

  test("follows the active language", () => {
    const german = kitStrings(de, "de")
    const text = deniedText({ kind: "denied", label: "blocked", refusal: "policy", reason: "Nicht erlaubt" }, german)
    expect(text.title).toBe(de["kit.tool.refusal.policy"])
    expect(text.title).not.toBe(en["kit.tool.refusal.policy"])
    expect(text.detail).toBe(fillTemplate(de["kit.tool.refusal.reason"], { reason: "Nicht erlaubt" }))
  })
})
