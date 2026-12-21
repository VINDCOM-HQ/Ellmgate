import { describe, expect, it, mock } from "bun:test"
import { render } from "svelte/server"
import { registerSvelteSsr } from "../../../test-support/svelte-ssr.ts"
import type { PersonaForm } from "./persona-form"

registerSvelteSsr()
mock.module("#lib/stores/toast.svelte.ts", () => ({ addToast: () => {} }))
const { default: PersonaEditorFields } = await import("./PersonaEditorFields.svelte")
const base: PersonaForm = {
  name: "fixture-persona", description: "Fixture", specialty: "testing", mode: "all",
  prompt: "Synthetic fixture instructions", color: "#3498DB", hidden: true, enabled: true,
  modelStrategy: "inherit", model: "", routingRules: [], permissionRules: [],
}
function editor(values: Partial<PersonaForm> = {}) {
  return render(PersonaEditorFields, { props: {
    form: { ...base, ...values }, editingId: "fixture", availableModels: [{ providerId: "fixture", modelId: "chat" }],
    toolAccessCategories: [{ id: "read", label: "Read files", description: "Read access" }],
  } }).body
}

describe("persona configuration page fields", () => {
  it("retains all sections and identity, prompt and visibility values", () => {
    const html = editor()
    expect(html).toContain('aria-label="Persona configuration sections"')
    for (const value of ["Identity", "Models &amp; routing", "System prompt", "Appearance &amp; visibility", "Permissions &amp; tools", "Harness", "Availability", "Synthetic fixture instructions", 'value="testing"', "Hidden from autocomplete"]) expect(html).toContain(value)
    expect(html).not.toContain('role="dialog"')
  })
  it("renders the harness and availability sections from the bound forms", () => {
    const html = editor()
    expect(html).toContain("Give this persona its own harness")
    expect(html).toContain("Choose the apps that offer this persona and who receives it.")
  })
  it("preserves fixed models and all four strategies", () => {
    const html = editor({ modelStrategy: "fixed", model: "fixture/chat" })
    for (const strategy of ["inherit", "user_choice", "fixed", "routed"]) expect(html).toContain(`value="${strategy}"`)
    expect(html).toMatch(/value="fixture\/chat"[^>]*selected/)
  })
  it("retains routing conditions, priorities and tool permission actions", () => {
    const html = editor({ modelStrategy: "routed", routingRules: [{ model: "fixture/chat", label: "Synthetic route", priority: 4, conditions: [{ type: "file_count", operator: "gte", value: 2 }] }], permissionRules: [{ permission: "read", pattern: "docs/**", action: "deny" }] })
    for (const value of ["Synthetic route", 'value="4"', 'value="2"', 'value="docs/**"', 'aria-label="Permission 1"', 'aria-label="Remove permission rule 1"', "Read files"]) expect(html).toContain(value)
  })
})
