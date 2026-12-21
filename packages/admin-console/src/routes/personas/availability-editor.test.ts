import { describe, expect, it } from "bun:test"
import { render } from "svelte/server"
import { registerSvelteSsr } from "../../../test-support/svelte-ssr.ts"
import { availabilityForm } from "#lib/personas/availability-form.ts"

registerSvelteSsr()
const { default: AvailabilityEditor } = await import("./AvailabilityEditor.svelte")
const { default: FormerBuiltInNotice } = await import("./FormerBuiltInNotice.svelte")

const ROLE = "c1000000-0000-4000-8000-000000000001"
const targets = { users: [], roles: [{ id: ROLE, label: "Engineering" }], departments: [] }

const editor = (form = availabilityForm(undefined)) => render(AvailabilityEditor, { props: { form, targets } }).body

describe("AvailabilityEditor", () => {
  it("offers every app and everyone by default", () => {
    const html = editor()
    expect(html).toMatch(/checked[^>]*>\s*Every app/)
    expect(html).toContain("Everyone in the organisation.")
    expect(html).not.toContain("Desktop")
  })

  it("shows the chosen apps and roles, and warns when no app is chosen", () => {
    const html = editor(availabilityForm({ apps: ["vscode"], roleIds: [ROLE] }))
    expect(html).toMatch(/chip-toggle chip-toggle-active[^>]*>\s*<input[^>]*checked[^>]*>\s*VS Code/)
    expect(html).toContain("Engineering")
    expect(editor(availabilityForm({ apps: [] }))).toContain("No app is chosen, so no one is offered this agent.")
  })
})

describe("FormerBuiltInNotice", () => {
  it("explains the flag and offers to delete the copy or keep it as custom", () => {
    const html = render(FormerBuiltInNotice, { props: { name: "code-review", onkeep: () => {}, ondelete: () => {} } }).body
    expect(html).toContain("Former built-in agent")
    expect(html).toContain("counts as a custom persona")
    expect(html).toContain("Keep as custom")
    expect(html).toContain("Delete this copy")
  })
})
