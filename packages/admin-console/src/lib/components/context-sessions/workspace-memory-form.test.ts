import { describe, expect, it } from "bun:test"
import { MemoryPolicy } from "@vindcom/platform-core/schemas/memory-policy"
import {
  INITIAL_WORKSPACE_MEMORY_FORM,
  WORKSPACE_MEMORY_COPY,
  buildWorkspaceMemoryRequest,
  isWorkspaceMemoryFormValid,
  parseWorkspaceMemoryView,
  workspaceMemoryErrors,
  workspaceMemoryFormFromPolicy,
} from "./workspace-memory-form"
import { isSingleSentence } from "#lib/components/settings/setting-row.ts"

describe("workspace memory form", () => {
  it("starts with memory off and every limit blank", () => {
    expect(INITIAL_WORKSPACE_MEMORY_FORM).toEqual({
      enabled: false,
      retentionInput: "",
      capInput: "",
      hallsInput: "",
      digestInput: "",
    })
  })

  it("shows zero limits as blank and halls one per line", () => {
    expect(
      workspaceMemoryFormFromPolicy({
        enabled: true,
        retentionDays: 0,
        maxFactsPerWorkspace: 250,
        disallowedHalls: ["personal", "secrets"],
        digestTokens: 200,
      }),
    ).toEqual({ enabled: true, retentionInput: "", capInput: "250", hallsInput: "personal\nsecrets", digestInput: "" })
  })

  it("builds a request the API schema accepts, with blanks meaning no limit and the default digest", () => {
    const request = buildWorkspaceMemoryRequest({
      enabled: true,
      retentionInput: " 90 ",
      capInput: "",
      hallsInput: "Personal Data\n\nsecrets, team notes",
      digestInput: "",
    })
    expect(request).toEqual({
      enabled: true,
      retentionDays: 90,
      maxFactsPerWorkspace: 0,
      disallowedHalls: ["Personal Data", "secrets", "team notes"],
      digestTokens: 200,
    })
    expect(MemoryPolicy.Update.safeParse(request).success).toBe(true)
  })

  it.each([
    ["retention", { retentionInput: "-1" }, "retention"],
    ["retention", { retentionInput: "3651" }, "retention"],
    ["retention", { retentionInput: "1.5" }, "retention"],
    ["cap", { capInput: "abc" }, "cap"],
    ["cap", { capInput: "100001" }, "cap"],
    ["digest", { digestInput: "2001" }, "digest"],
    ["halls", { hallsInput: "../etc" }, "halls"],
    ["halls", { hallsInput: "h".repeat(65) }, "halls"],
    ["halls", { hallsInput: Array.from({ length: 65 }, (_, i) => `hall_${i}`).join("\n") }, "halls"],
  ] as const)("flags an invalid %s", (_label, patch, key) => {
    const form = { ...INITIAL_WORKSPACE_MEMORY_FORM, ...patch }
    expect(workspaceMemoryErrors(form)[key]).not.toBeNull()
    expect(isWorkspaceMemoryFormValid(form)).toBe(false)
  })

  it("accepts a valid form", () => {
    const form = { enabled: true, retentionInput: "30", capInput: "500", hallsInput: "personal", digestInput: "400" }
    expect(workspaceMemoryErrors(form)).toEqual({ retention: null, cap: null, halls: null, digest: null })
    expect(isWorkspaceMemoryFormValid(form)).toBe(true)
  })

  it("explains every setting and where it applies", () => {
    for (const copy of Object.values(WORKSPACE_MEMORY_COPY)) {
      expect(copy.label.length).toBeGreaterThan(0)
      expect(copy.help.length).toBeGreaterThan(0)
      expect(copy.appliesTo).toBe("Desktop, terminal, VS Code")
      expect(isSingleSentence(copy.help)).toBe(true)
      expect(copy.details.length).toBeGreaterThan(0)
    }
  })

  it("keeps the privacy promises in the explanation", () => {
    const details = WORKSPACE_MEMORY_COPY.enabled.details.join(" ")
    expect(WORKSPACE_MEMORY_COPY.enabled.help).toContain("on each person's computer")
    expect(details).toContain("encrypted and tied to their sign-in")
    expect(details).toContain("never shared with other people or projects")
    expect(details).toContain("Facts that look like secrets are refused")
  })
})

describe("parseWorkspaceMemoryView", () => {
  it("reads a server view into a form and the invalid flag", () => {
    expect(
      parseWorkspaceMemoryView({
        ...MemoryPolicy.DEFAULTS,
        enabled: true,
        configured: true,
        invalid: true,
        updatedAt: null,
      }),
    ).toEqual({ form: { ...INITIAL_WORKSPACE_MEMORY_FORM, enabled: true }, invalid: true })
  })

  it("returns null for a body that does not match the schema instead of throwing", () => {
    expect(parseWorkspaceMemoryView({ enabled: "yes" })).toBeNull()
    expect(parseWorkspaceMemoryView(null)).toBeNull()
    expect(parseWorkspaceMemoryView("x")).toBeNull()
  })
})
