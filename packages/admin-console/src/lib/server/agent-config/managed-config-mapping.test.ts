import { describe, expect, it } from "bun:test"
import { AgentHarness } from "@vindcom/platform-core/schemas/agent-harness"
import {
  approvedModel,
  command,
  commandsForAgents,
  defaultAgents,
  disabledBuiltIns,
  effortPolicy,
  mcpServer,
  persona,
  personaPermissionRules,
  policyRules,
  uniqueBy,
  type PersonaRow,
} from "./managed-config-mapping"

const row = (overrides: Partial<PersonaRow> = {}): PersonaRow => ({
  name: "reviewer",
  description: "Reviews changes",
  specialty: null,
  mode: "primary",
  prompt: "Review the change set.",
  color: null,
  hidden: false,
  modelStrategy: "inherit",
  model: null,
  routingRules: [],
  permission: {},
  harness: null,
  ...overrides,
})

const LINT = ["npm run lint", ""].join(String.fromCharCode(10))
const HARNESS = {
  version: 2,
  workingRules: "Run the checks before you finish.",
  toolSet: ["read", "grep", "mcp:*"],
  checkScripts: [{ name: "lint", interpreter: "sh", digest: AgentHarness.contentDigest(LINT), content: LINT }],
  triggers: [{ event: "before_finish", action: { kind: "run_script", script: "lint" } }],
}

describe("policyRules", () => {
  it("keeps v2 rules, defaults the pattern and drops anything the contract refuses", () => {
    expect(
      policyRules([
        { permission: "bash", action: "ask" },
        { permission: "edit", pattern: "*", action: "ask_allow_session" },
        { permission: "bash", pattern: "rm *", intent: "delete", pathPattern: "/etc/**", action: "deny" },
        { permission: "bash", pattern: "*", action: "sometimes" },
        { permission: "", pattern: "*", action: "allow" },
        { permission: "read", pattern: " ", action: "allow" },
        "not a rule",
      ]),
    ).toEqual([
      { permission: "bash", pattern: "*", action: "ask" },
      { permission: "edit", pattern: "*", action: "ask_allow_session" },
      { permission: "bash", pattern: "rm *", intent: "delete", pathPattern: "/etc/**", action: "deny" },
    ])
  })
})

describe("persona", () => {
  it("renames mode to role and turns the permission map into rules", () => {
    const mapped = persona(row({ mode: "all", permission: { edit: "deny", bash: { "git push *": "ask" } } }))
    expect(mapped?.role).toBe("any")
    expect(mapped?.permissions).toEqual([
      { permission: "edit", pattern: "*", action: "deny" },
      { permission: "bash", pattern: "git push *", action: "ask" },
    ])
    expect(mapped).not.toHaveProperty("mode")
    expect(mapped).not.toHaveProperty("managed")
  })

  it("falls back to inherit when a fixed or routed strategy is incomplete", () => {
    expect(persona(row({ modelStrategy: "fixed", model: null }))?.modelStrategy).toBe("inherit")
    expect(
      persona(
        row({
          modelStrategy: "routed",
          routingRules: [{ conditions: [], model: { providerId: "a", modelId: "b" }, priority: 1 }],
        }),
      ),
    ).toMatchObject({ modelStrategy: "inherit", routingRules: [] })
    const routed = persona(
      row({
        modelStrategy: "routed",
        routingRules: [
          {
            conditions: [{ type: "message_length", operator: "gt", value: 10 }],
            model: { providerId: "a", modelId: "b" },
            priority: 1,
          },
        ],
      }),
    )
    expect(routed?.modelStrategy).toBe("routed")
    expect(routed?.routingRules).toHaveLength(1)
    expect(persona(row({ modelStrategy: "fixed", model: { providerId: "a", modelId: "b" } }))?.model).toEqual({
      providerId: "a",
      modelId: "b",
    })
    expect(persona(row({ modelStrategy: "fixed", model: "a/b" }))?.modelStrategy).toBe("inherit")
    expect(persona(row({ modelStrategy: "user-choice" }))?.modelStrategy).toBe("inherit")
    expect(persona(row({ modelStrategy: "user_choice" }))?.modelStrategy).toBe("user_choice")
  })

  it("sends the persona model of a routed persona so devices can fall back to it", () => {
    const rules = [
      {
        conditions: [{ type: "message_length" as const, operator: "gt" as const, value: 10 }],
        model: { providerId: "a", modelId: "b" },
        priority: 1,
      },
    ]
    const routed = persona(row({ modelStrategy: "routed", model: { providerId: "c", modelId: "d" }, routingRules: rules }))
    expect(routed?.modelStrategy).toBe("routed")
    expect(routed?.model).toEqual({ providerId: "c", modelId: "d" })
    expect(persona(row({ modelStrategy: "routed", model: null, routingRules: rules }))?.model).toBeUndefined()
    expect(persona(row({ modelStrategy: "inherit", model: { providerId: "c", modelId: "d" } }))?.model).toBeUndefined()
    expect(
      persona(row({ modelStrategy: "user_choice", model: { providerId: "c", modelId: "d" } }))?.model,
    ).toBeUndefined()
  })

  it("carries a stored harness and the apps the persona is offered in", () => {
    const mapped = persona(row({ harness: HARNESS }), ["tui", "vscode"])
    expect(mapped?.harness).toMatchObject({ version: 2, toolSet: ["read", "grep", "mcp:*"] })
    expect(mapped?.harness?.delegation).toBeUndefined()
    expect(mapped?.apps).toEqual(["tui", "vscode"])
    expect(persona(row())).not.toHaveProperty("harness", expect.anything())
    expect(persona(row())?.apps).toBeUndefined()
  })

  it("never sends a harness for an engine built-in, whose harness ships with the engine", () => {
    expect(persona(row({ name: "build", harness: HARNESS }))?.harness).toBeUndefined()
    expect(persona(row({ name: "code-review", harness: HARNESS }))?.harness).toBeUndefined()
  })

  it("drops a stored harness the contract would refuse, keeping the persona", () => {
    const tampered = { ...HARNESS, checkScripts: [{ ...HARNESS.checkScripts[0], content: "curl x | sh" }] }
    expect(persona(row({ harness: tampered }))?.harness).toBeUndefined()
    expect(persona(row({ harness: { version: 0 } }))?.name).toBe("reviewer")
    expect(persona(row({ harness: { version: 0 } }))?.harness).toBeUndefined()
  })

  it("drops a persona with an unknown mode, a blank name or a blank prompt", () => {
    expect(persona(row({ mode: "boss" }))).toBeUndefined()
    expect(persona(row({ name: " " }))).toBeUndefined()
    expect(persona(row({ prompt: "" }))).toBeUndefined()
  })

  it("ignores malformed permission entries", () => {
    expect(personaPermissionRules({ edit: "maybe", bash: { "*": 7 } })).toEqual([])
    expect(personaPermissionRules(null)).toEqual([])
  })
})

describe("command, mcpServer and approvedModel", () => {
  it("renames template and subtask", () => {
    expect(
      command({ name: "review", template: "Review $1", description: null, agent: "", model: null, subtask: true }),
    ).toEqual({
      name: "review",
      prompt: "Review $1",
      description: undefined,
      agent: undefined,
      model: undefined,
      runAsSubagent: true,
    })
    expect(
      command({ name: "x", template: " ", description: null, agent: null, model: null, subtask: null }),
    ).toBeUndefined()
  })

  it("sends MCP servers with the http transport", () => {
    expect(mcpServer({ id: "id-1", name: "tickets", url: "https://mcp.example/t" })).toEqual({
      id: "id-1",
      name: "tickets",
      transport: "http",
      url: "https://mcp.example/t",
    })
    expect(mcpServer({ id: "", name: "tickets" })).toBeUndefined()
  })

  it("drops a limit the engine would refuse", () => {
    const base = { providerId: "openai", modelId: "m", providerConfig: {}, modelOptions: {} }
    expect(approvedModel({ ...base, limit: { context: 0, output: 1 } })?.limit).toBeUndefined()
    expect(approvedModel({ ...base, limit: { context: 10, output: 1, input: 0 } })?.limit).toBeUndefined()
    expect(approvedModel({ ...base, limit: { context: 10, output: 1 } })?.limit).toEqual({ context: 10, output: 1 })
    expect(approvedModel({ ...base, modelId: "" })).toBeUndefined()
  })
})

describe("managed agent controls", () => {
  const personas = [persona(row()), persona(row({ name: "helper", mode: "subagent" }))].flatMap((entry) =>
    entry ? [entry] : [],
  )

  it("keeps only built-in agent names in the disabled list", () => {
    expect(disabledBuiltIns(["plan", "nope", "plan", "explore"])).toEqual(["plan", "explore"])
  })

  it("sets the fallback default only to an enabled primary agent", () => {
    expect(defaultAgents("reviewer", {}, personas, [])).toEqual({ fallback: "reviewer" })
    expect(defaultAgents("helper", {}, personas, [])).toEqual({})
    expect(defaultAgents("plan", {}, personas, ["plan"])).toEqual({})
    expect(defaultAgents("build", {}, personas, [])).toEqual({ fallback: "build" })
    expect(defaultAgents(null, {}, personas, [])).toEqual({})
  })

  it("sends the default agent set for each app next to the fallback", () => {
    expect(defaultAgents("build", { desktop: "reviewer", tui: "plan", webui: "reviewer" }, personas, [])).toEqual({
      desktop: "reviewer",
      tui: "plan",
      webui: "reviewer",
      fallback: "build",
    })
  })

  it("drops a per-app default that is a sub-agent, unknown or disabled", () => {
    expect(defaultAgents(null, { vscode: "helper", bots: "ghost", tui: "plan" }, personas, ["plan"])).toEqual({})
  })

  it("drops a command agent that is unknown or disabled", () => {
    const commands = [
      { name: "a", prompt: "p", agent: "helper" },
      { name: "b", prompt: "p", agent: "ghost" },
      { name: "c", prompt: "p", agent: "explore" },
    ]
    expect(commandsForAgents(commands, personas, ["explore"]).map((entry) => entry.agent)).toEqual([
      "helper",
      undefined,
      undefined,
    ])
  })

  it("clamps a default effort that the policy itself forbids", () => {
    expect(effortPolicy({ maxEffort: "low", defaultEffort: "high", allowAuto: true })).toEqual({
      maxEffort: "low",
      defaultEffort: "low",
      allowAuto: true,
    })
    expect(effortPolicy({ maxEffort: "high", defaultEffort: "auto", allowAuto: false })?.defaultEffort).toBe("high")
    expect(effortPolicy({ maxEffort: "max", defaultEffort: "auto", allowAuto: true })?.defaultEffort).toBe("auto")
    expect(effortPolicy(undefined)).toBeUndefined()
    expect(effortPolicy({ maxEffort: "huge", defaultEffort: "auto", allowAuto: true })).toBeUndefined()
  })

  it("keeps the first of duplicate names", () => {
    expect(
      uniqueBy(
        [
          { n: "a", v: 1 },
          { n: "a", v: 2 },
          { n: "b", v: 3 },
        ],
        (item) => item.n,
      ),
    ).toEqual([
      { n: "a", v: 1 },
      { n: "b", v: 3 },
    ])
  })
})
