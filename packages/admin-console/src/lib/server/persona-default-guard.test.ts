import { describe, expect, it, mock } from "bun:test"

mock.module("#db", () => ({
  db: () => {
    throw new Error("no database in this test")
  },
}))

const { PersonaDefaultGuard } = await import("./persona-default-guard")

const persona = (name: string, extra: Record<string, unknown> = {}) => ({
  id: `${name}-id`,
  name,
  prompt: `You are ${name}.`,
  mode: "primary",
  enabled: true,
  hidden: false,
  model: null,
  permission: null,
  ...extra,
})

const tenant = (extra: Record<string, unknown> = {}) => ({
  defaultPersonaName: null,
  consoleAssistantPersonaName: null,
  disabledNativeAgents: [],
  defaultAgents: {},
  ...extra,
})

describe("PersonaDefaultGuard.refusal", () => {
  it("refuses deleting the last usable primary persona", () => {
    const rows = [persona("build"), persona("helper", { mode: "subagent" })]
    expect(PersonaDefaultGuard.refusal(tenant(), rows, { kind: "delete", id: "build-id" })).toContain(
      "no usable agent",
    )
  })

  it("refuses disabling, hiding or demoting the last usable primary persona", () => {
    const rows = [persona("build")]
    for (const fields of [{ enabled: false }, { hidden: true }, { mode: "subagent" }]) {
      expect(PersonaDefaultGuard.refusal(tenant(), rows, { kind: "update", id: "build-id", fields })).toContain(
        "no usable agent",
      )
    }
  })

  it("refuses removing a persona that is named as an app's default", () => {
    const rows = [persona("build"), persona("coder")]
    const settings = tenant({ defaultAgents: { tui: "coder" } })
    expect(PersonaDefaultGuard.refusal(settings, rows, { kind: "delete", id: "coder-id" })).toBe(
      "coder is the default agent for Terminal (TUI). Choose another default first.",
    )
  })

  it("refuses renaming or disabling the organisation default", () => {
    const rows = [persona("build"), persona("coder")]
    const settings = tenant({ defaultPersonaName: "coder" })
    const rename = { kind: "update" as const, id: "coder-id", fields: { name: "writer" } }
    const disable = { kind: "update" as const, id: "coder-id", fields: { enabled: false } }
    expect(PersonaDefaultGuard.refusal(settings, rows, rename)).toContain("coder is the default agent")
    expect(PersonaDefaultGuard.refusal(settings, rows, disable)).toContain("coder is the default agent")
  })

  it("refuses renaming the organisation default even when the renamed persona would still be the fallback", () => {
    const rows = [persona("coder"), persona("build")]
    const settings = tenant({ defaultPersonaName: "coder" })
    const rename = { kind: "update" as const, id: "coder-id", fields: { name: "assistant" } }
    expect(PersonaDefaultGuard.refusal(settings, rows, rename)).toContain("coder is the default agent")
  })

  it("allows removing a persona that is only the fallback while another usable agent remains", () => {
    const rows = [persona("build"), persona("plan")]
    expect(PersonaDefaultGuard.refusal(tenant(), rows, { kind: "delete", id: "build-id" })).toBeNull()
  })

  it("allows edits that keep the persona usable, and changes to other personas", () => {
    const rows = [persona("build"), persona("helper", { mode: "subagent" })]
    const settings = tenant({ defaultPersonaName: "build" })
    const rename = { kind: "update" as const, id: "helper-id", fields: { name: "assistant" } }
    expect(PersonaDefaultGuard.refusal(settings, rows, rename)).toBeNull()
    expect(PersonaDefaultGuard.refusal(settings, rows, { kind: "delete", id: "helper-id" })).toBeNull()
    const keep = { kind: "update" as const, id: "build-id", fields: { enabled: true, mode: "all" } }
    expect(PersonaDefaultGuard.refusal(settings, rows, keep)).toBeNull()
  })

  it("does not block edits on a tenant that already has no usable agent", () => {
    const rows = [persona("helper", { mode: "subagent" })]
    const edit = { kind: "update" as const, id: "helper-id", fields: { name: "assistant" } }
    expect(PersonaDefaultGuard.refusal(tenant(), rows, edit)).toBeNull()
  })

  it("allows enabling a primary persona on a tenant that has none", () => {
    const rows = [persona("build", { enabled: false })]
    const enable = { kind: "update" as const, id: "build-id", fields: { enabled: true } }
    expect(PersonaDefaultGuard.refusal(tenant(), rows, enable)).toBeNull()
  })
})
