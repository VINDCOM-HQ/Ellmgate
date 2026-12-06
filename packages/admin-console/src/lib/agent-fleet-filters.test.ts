import { describe, expect, it } from "bun:test"
import {
  AGENT_FLEET_TYPE_OPTIONS,
  agentTypeBadge,
  countActiveAgentFleetFilters,
  defaultAgentFleetFilterContext,
  defaultAgentFleetFilterState,
  filterAndSortAgents,
  type AgentFleetFilterItem,
} from "./agent-fleet-filters"

const nowMs = Date.parse("2026-06-18T12:00:00.000Z")

const baseAgent = (overrides: Partial<AgentFleetFilterItem> = {}): AgentFleetFilterItem => ({
  id: "agent-1",
  userDisplayName: "Alice Example",
  userEmail: "alice@example.com",
  hostname: "alice-laptop",
  machineUpn: "alice@corp.example.com",
  agentType: "desktop",
  sessionCount: 2,
  uptimeSeconds: 3600,
  upnMismatch: false,
  lastHeartbeatAt: "2026-06-18T11:59:30.000Z",
  integrationLabel: null,
  ...overrides,
})

describe("agent-fleet-filters", () => {
  it("counts active filters excluding defaults", () => {
    expect(countActiveAgentFleetFilters(defaultAgentFleetFilterState())).toBe(0)
    expect(
      countActiveAgentFleetFilters({
        ...defaultAgentFleetFilterState(),
        searchQuery: "alice",
        statusFilter: "online",
        sortBy: "hostname",
      }),
    ).toBe(3)
  })

  it("filters by search, status, type, usage, and UPN mismatch", () => {
    const agents = [
      baseAgent(),
      baseAgent({
        id: "agent-2",
        userDisplayName: "Bob Example",
        userEmail: "bob@example.com",
        hostname: "bob-tui",
        agentType: "tui",
        lastHeartbeatAt: "2026-06-18T11:52:00.000Z",
        upnMismatch: true,
      }),
      baseAgent({
        id: "agent-3",
        userDisplayName: "Integration: n8n",
        userEmail: "n8n@integration.internal",
        hostname: "integration:n8n-prod",
        agentType: "integration",
        integrationLabel: "n8n prod",
        lastHeartbeatAt: null,
      }),
    ]

    const context = {
      ...defaultAgentFleetFilterContext(nowMs),
      usageTokensForAgent: (agent: AgentFleetFilterItem) => (agent.id === "agent-1" ? 1000 : 0),
      usageCostForAgent: () => 0,
    }

    expect(filterAndSortAgents(agents, { ...defaultAgentFleetFilterState(), statusFilter: "stale" }, context)).toEqual([
      agents[1],
    ])

    expect(
      filterAndSortAgents(agents, { ...defaultAgentFleetFilterState(), typeFilter: "integration" }, context),
    ).toEqual([agents[2]])

    expect(filterAndSortAgents(agents, { ...defaultAgentFleetFilterState(), usageFilter: "with" }, context)).toEqual([
      agents[0],
    ])

    expect(filterAndSortAgents(agents, { ...defaultAgentFleetFilterState(), upnMismatchOnly: true }, context)).toEqual([
      agents[1],
    ])

    expect(filterAndSortAgents(agents, { ...defaultAgentFleetFilterState(), searchQuery: "n8n" }, context)).toEqual([
      agents[2],
    ])
  })

  it("sorts agents by configured sort option", () => {
    const agents = [
      baseAgent({ id: "a", hostname: "z-host", sessionCount: 1, uptimeSeconds: 100 }),
      baseAgent({
        id: "b",
        hostname: "a-host",
        userDisplayName: "Zara",
        lastHeartbeatAt: "2026-06-18T11:30:00.000Z",
        sessionCount: 5,
        uptimeSeconds: 500,
      }),
      baseAgent({
        id: "c",
        hostname: "m-host",
        userDisplayName: "Mia",
        lastHeartbeatAt: "2026-06-18T11:50:00.000Z",
        sessionCount: 3,
        uptimeSeconds: 300,
      }),
    ]

    const context = {
      ...defaultAgentFleetFilterContext(nowMs),
      usageTokensForAgent: (agent: AgentFleetFilterItem) => (agent.id === "a" ? 500 : agent.id === "b" ? 100 : 300),
      usageCostForAgent: (agent: AgentFleetFilterItem) => (agent.id === "b" ? 200 : 100),
    }

    expect(
      filterAndSortAgents(agents, { ...defaultAgentFleetFilterState(), sortBy: "hostname" }, context).map(
        (agent) => agent.id,
      ),
    ).toEqual(["b", "c", "a"])

    expect(
      filterAndSortAgents(agents, { ...defaultAgentFleetFilterState(), sortBy: "tokens" }, context).map(
        (agent) => agent.id,
      ),
    ).toEqual(["a", "c", "b"])

    expect(
      filterAndSortAgents(agents, { ...defaultAgentFleetFilterState(), sortBy: "status" }, context).map(
        (agent) => agent.id,
      ),
    ).toEqual(["a", "c", "b"])
  })
})

describe("VS Code fleet type", () => {
  it("offers a VS Code filter and filters to VS Code registrations", () => {
    expect(AGENT_FLEET_TYPE_OPTIONS.map((option) => option.value)).toContain("vscode")
    const agents = [baseAgent({ id: "d" }), baseAgent({ id: "v", agentType: "vscode" })]
    expect(
      filterAndSortAgents(
        agents,
        { ...defaultAgentFleetFilterState(), typeFilter: "vscode" },
        defaultAgentFleetFilterContext(nowMs),
      ).map((agent) => agent.id),
    ).toEqual(["v"])
  })

  it("labels VS Code with its own badge and falls back to the raw type", () => {
    expect(agentTypeBadge("vscode")).toEqual({ label: "VS Code", variant: "amber" })
    expect(agentTypeBadge("desktop")).toEqual({ label: "Desktop", variant: "blue" })
    expect(agentTypeBadge("cli")).toEqual({ label: "cli", variant: "gray" })
  })
})
