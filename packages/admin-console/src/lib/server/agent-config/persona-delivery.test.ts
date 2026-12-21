import { describe, expect, it } from "bun:test"
import { deliverPersonas, type DeliveryInput } from "./persona-delivery"
import type { PersonaAvailability } from "./persona-availability"
import type { PersonaRow } from "./managed-config-mapping"

const TENANT = "a1000000-0000-4000-8000-000000000001"
const FOREIGN_TENANT = "f9000000-0000-4000-8000-000000000009"
const ALICE = "b1000000-0000-4000-8000-000000000001"
const BOB = "b2000000-0000-4000-8000-000000000002"
const HR_ROLE = "c1000000-0000-4000-8000-000000000001"

type Row = PersonaRow & { readonly enabled: boolean }

const row = (name: string, fields: Partial<Row> = {}): Row => ({
  name,
  description: null,
  specialty: null,
  mode: "subagent",
  prompt: `You are ${name}.`,
  color: null,
  hidden: false,
  modelStrategy: "inherit",
  model: null,
  routingRules: [],
  permission: {},
  harness: { version: 1, workingRules: `Rules for ${name}.` },
  enabled: true,
  ...fields,
})

const availability = (personaName: string, fields: Partial<PersonaAvailability.Row> = {}): PersonaAvailability.Row => ({
  tenantId: TENANT,
  personaName,
  apps: null,
  userIds: null,
  roleIds: null,
  departmentIds: null,
  ...fields,
})

const input = (fields: Partial<DeliveryInput> = {}): DeliveryInput => ({
  rows: [row("build", { mode: "primary", harness: null }), row("hr-helper"), row("reviewer")],
  availability: [],
  tenantDisabled: [],
  consoleAssistantPersonaName: null,
  improvement: null,
  caller: { tenantId: TENANT, userId: BOB, roleIds: [], departmentIds: [] },
  ...fields,
})

const names = (delivered: ReturnType<typeof deliverPersonas>) => delivered.personas.map((entry) => entry.name)

describe("deliverPersonas", () => {
  it("delivers every enabled persona with its harness when nothing is targeted", () => {
    const delivered = deliverPersonas(input())
    expect(names(delivered)).toEqual(["build", "hr-helper", "reviewer"])
    expect(delivered.personas.find((entry) => entry.name === "reviewer")?.harness?.workingRules).toBe(
      "Rules for reviewer.",
    )
    expect(delivered.agentAvailability).toBeUndefined()
    expect(delivered.improvementPolicy).toBeUndefined()
    expect(delivered.disabled).toEqual([])
  })

  it("sends a persona only to the users, roles and departments it targets", () => {
    const targeted = input({ availability: [availability("hr-helper", { roleIds: [HR_ROLE] })] })
    expect(names(deliverPersonas(targeted))).toEqual(["build", "reviewer"])
    const hr = { ...targeted, caller: { ...targeted.caller, roleIds: [HR_ROLE] } }
    expect(names(deliverPersonas(hr))).toEqual(["build", "hr-helper", "reviewer"])
  })

  it("carries the apps a custom persona is offered in", () => {
    const delivered = deliverPersonas(input({ availability: [availability("reviewer", { apps: ["vscode"] })] }))
    expect(delivered.personas.find((entry) => entry.name === "reviewer")?.apps).toEqual(["vscode"])
    expect(delivered.agentAvailability).toBeUndefined()
  })

  it("emits agent availability for built-ins and offers a refused built-in in no app", () => {
    const delivered = deliverPersonas(
      input({
        availability: [
          availability("build", { apps: ["tui", "desktop"] }),
          availability("code-review", { userIds: [ALICE] }),
          availability("spec", { apps: ["vscode"] }),
        ],
      }),
    )
    expect(delivered.agentAvailability).toEqual({ build: ["tui", "desktop"], "code-review": [], spec: ["vscode"] })
    expect(delivered.personas.find((entry) => entry.name === "build")?.apps).toEqual(["tui", "desktop"])
    expect(delivered.personas.find((entry) => entry.name === "build")?.harness).toBeUndefined()
  })

  it("switches off a contract built-in the caller is refused and does not deliver its row", () => {
    const delivered = deliverPersonas(input({ availability: [availability("build", { userIds: [ALICE] })] }))
    expect(names(delivered)).toEqual(["hr-helper", "reviewer"])
    expect(delivered.disabled).toEqual(["build"])
    expect(delivered.agentAvailability).toEqual({ build: [] })
  })

  it("ships nothing of a persona paused for the edition cap, harness included", () => {
    const delivered = deliverPersonas(input({ rows: [row("build"), row("reviewer", { enabled: false })] }))
    expect(names(delivered)).toEqual(["build"])
    expect(JSON.stringify(delivered)).not.toContain("Rules for reviewer.")
  })

  it("leaves out the console assistant persona", () => {
    expect(names(deliverPersonas(input({ consoleAssistantPersonaName: "reviewer" })))).toEqual(["build", "hr-helper"])
  })

  it("ignores another tenant's availability rows (foreign-tenant negative control)", () => {
    const foreign = availability("hr-helper", { tenantId: FOREIGN_TENANT, userIds: [ALICE] })
    const delivered = deliverPersonas(input({ availability: [foreign, { ...foreign, personaName: "build", apps: [] }] }))
    expect(names(delivered)).toEqual(["build", "hr-helper", "reviewer"])
    expect(delivered.agentAvailability).toBeUndefined()
    expect(delivered.disabled).toEqual([])
  })

  it("sends the improvement policy only to the callers it targets", () => {
    const improvement = { policy: { agents: "all" as const, lessons: true }, audience: { userIds: [ALICE] } }
    expect(deliverPersonas(input({ improvement })).improvementPolicy).toBeUndefined()
    const alice = input({ improvement, caller: { tenantId: TENANT, userId: ALICE, roleIds: [], departmentIds: [] } })
    expect(deliverPersonas(alice).improvementPolicy).toEqual({ agents: "all", lessons: true })
  })

  it("names only agents the caller receives in a named improvement policy", () => {
    const improvement = { policy: { agents: ["reviewer", "hr-helper", "code-review"], lessons: false } }
    const delivered = deliverPersonas(
      input({ improvement, availability: [availability("hr-helper", { roleIds: [HR_ROLE] })] }),
    )
    expect(delivered.improvementPolicy).toEqual({ agents: ["reviewer", "code-review"], lessons: false })
    const none = input({
      improvement: { policy: { agents: ["hr-helper"], lessons: false } },
      availability: [availability("hr-helper", { roleIds: [HR_ROLE] })],
    })
    expect(deliverPersonas(none).improvementPolicy).toBeUndefined()
  })

  it("ignores a stored improvement policy that does not parse", () => {
    expect(deliverPersonas(input({ improvement: { policy: { agents: "some" } } })).improvementPolicy).toBeUndefined()
  })

  it("switches off any of the eleven built-ins through the contract list, former console seeds included", () => {
    const delivered = deliverPersonas(input({ tenantDisabled: ["code-review", "spec", "explore"] }))
    expect(delivered.disabled).toEqual(["code-review", "spec", "explore"])
    expect(delivered.agentAvailability).toBeUndefined()
  })

  it("counts a disabled kept copy of a former seed as switched off, so the engine's own agent stays off", () => {
    const delivered = deliverPersonas(input({ rows: [...input().rows, row("code-review", { enabled: false })] }))
    expect(delivered.disabled).toEqual(["code-review"])
    expect(names(delivered)).not.toContain("code-review")
  })
})
