import { describe, expect, test } from "bun:test"
import { strings as en } from "../../../locales/en"
import { strings as de } from "../../../locales/de"
import { fillTemplate, type KitStrings } from "../../../providers/kit-strings"
import { deniedText, describeToolError } from "./tool-error"

const kitStrings = (catalogue: Readonly<Record<keyof typeof en, string>>, locale: string): KitStrings => ({
  locale: () => locale,
  t: (key, params) => fillTemplate(catalogue[key], params),
})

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
    expect(describeToolError({ message: "Not allowed here", failure: "policy_denied" })).toEqual({
      kind: "denied",
      label: "blocked",
      refusal: "policy",
      reason: "Not allowed here",
    })
    expect(describeToolError({ message: "Organisation Policy Denial", failure: "permission_denied" })).toEqual({
      kind: "denied",
      label: "blocked",
      refusal: "policy",
      reason: "Organisation Policy Denial",
    })
    expect(describeToolError({ message: "The user dismissed this question", failure: "question_dismissed" })).toEqual({
      kind: "denied",
      label: "blocked",
      refusal: "dismissed",
    })
  })

  test("keeps a hostile reason as capped plain text", () => {
    const view = describeToolError({
      message: `\u001b[31m<img src=x onerror=alert(1)>\u001b[0m\u0007 ${"x".repeat(5_000)}`,
      failure: "policy_denied",
    })
    const reason = view.kind === "denied" ? (view.reason ?? "") : ""
    expect(reason.startsWith("<img src=x onerror=alert(1)> x")).toBe(true)
    expect(reason.includes("\u001b")).toBe(false)
    expect(reason.endsWith("…")).toBe(true)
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

  test("follows the active language", () => {
    const german = kitStrings(de, "de")
    const text = deniedText({ kind: "denied", label: "blocked", refusal: "policy", reason: "Nicht erlaubt" }, german)
    expect(text.title).toBe(de["kit.tool.refusal.policy"])
    expect(text.title).not.toBe(en["kit.tool.refusal.policy"])
    expect(text.detail).toBe(fillTemplate(de["kit.tool.refusal.reason"], { reason: "Nicht erlaubt" }))
  })
})
