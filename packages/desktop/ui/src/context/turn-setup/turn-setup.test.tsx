import { afterEach, describe, expect, test } from "bun:test"
import type { AgentProfile } from "@ellmgate-ai/sdk"
import {
  createFakeEngine,
  loadRecordedExchanges,
  type FakeEngine,
  type RecordedExchange,
} from "@ellmgate-ai/sdk/testing"
import { toBase64Url } from "@ellmgate-ai/util/base64url"
import { MemoryRouter, Route, createMemoryHistory } from "@solidjs/router"
import { createSignal, type ParentProps } from "solid-js"
import { render } from "solid-js/web"
import { DirectoryClientProvider } from "@/context/engine/directory-client"
import { EngineClientProvider } from "@/context/engine/engine-client"
import { EngineConnectionProvider } from "@/context/engine/engine-connection"
import { ConversationsProvider } from "@/context/conversation/conversation-store"
import { HostProvider, type Host } from "@/context/host/host-bridge"
import { LocaleProvider } from "@/context/locale/locale"
import { ModelCatalogProvider } from "@/context/models/model-catalog"
import { WorkspaceStoreProvider } from "@/context/workspace/workspace-store"
import { TurnSetupProvider, useTurnSetup } from "./turn-setup"

const WORKSPACE = "/home/dev/projects/atlas"
const ROSTER_CASE = "turn-setup-roster"

const REVIEWER: AgentProfile = {
  name: "reviewer",
  description: "Reviews a change against the house coding standards",
  mode: "primary",
  managed: true,
  toolRules: [],
}

const TRIAGE: AgentProfile = {
  name: "triage",
  description: "Sorts incoming issues and drafts a first reply",
  mode: "all",
  managed: true,
  toolRules: [],
}

const SCOUT: AgentProfile = {
  name: "scout",
  description: "Searches the workspace for a delegating agent",
  mode: "subagent",
  managed: true,
  toolRules: [],
}

const VAULT: AgentProfile = {
  name: "vault",
  description: "Held back from the composer by the console",
  mode: "primary",
  managed: true,
  hidden: true,
  toolRules: [],
}

const ROSTER: readonly AgentProfile[] = [REVIEWER, SCOUT, TRIAGE, VAULT]

const DESKTOP_DEFAULT_CASE = "turn-setup-desktop-default"

const DEFAULTED_ROSTER: readonly AgentProfile[] = [REVIEWER, SCOUT, { ...TRIAGE, isDefault: true }, VAULT]

function rosterExchange(caseName: string, roster: readonly AgentProfile[]): RecordedExchange {
  return {
    name: `listAgentProfiles.${caseName}`,
    case: caseName,
    operationId: "listAgentProfiles",
    request: { headers: { "x-ellmgate-client": "desktop/0.1.0; api=1; rev=1" } },
    response: { status: 200, body: { data: roster } },
  }
}

type Offered = readonly AgentProfile[]
type TurnSetup = ReturnType<typeof useTurnSetup>

function testHost(engine: FakeEngine): Host {
  return {
    platform: "desktop",
    version: "0.0.0",
    fetch: engine.fetch,
    openLink: async () => ({ kind: "opened" }),
    restart: async () => undefined,
    back: () => undefined,
    forward: () => undefined,
    notify: async () => undefined,
  }
}

function EngineStack(props: ParentProps<{ engine: FakeEngine }>) {
  return (
    <HostProvider value={testHost(props.engine)}>
      <LocaleProvider>
        <EngineConnectionProvider defaultUrl={props.engine.baseUrl}>
          <EngineClientProvider>
            <WorkspaceStoreProvider>{props.children}</WorkspaceStoreProvider>
          </EngineClientProvider>
        </EngineConnectionProvider>
      </LocaleProvider>
    </HostProvider>
  )
}

function OfferedAgents(props: { report: (agents: Offered, turnSetup: TurnSetup) => void }) {
  const turnSetup = useTurnSetup()
  props.report(turnSetup.agent.list(), turnSetup)
  return null
}

const mounted: (() => void)[] = []

afterEach(() => {
  mounted.splice(0).forEach((dispose) => dispose())
  document.body.innerHTML = ""
})

async function offeredAgents(caseName = ROSTER_CASE, roster: readonly AgentProfile[] = ROSTER) {
  const engine = createFakeEngine({
    exchanges: [...loadRecordedExchanges(), rosterExchange(caseName, roster)],
    cases: { listAgentProfiles: caseName },
  })
  const history = createMemoryHistory()
  history.set({ value: `/${toBase64Url(WORKSPACE)}` })
  const [offered, setOffered] = createSignal<Offered | undefined>(undefined)
  let setup: TurnSetup | undefined
  const host = document.createElement("div")
  document.body.appendChild(host)
  const ScopedProbe = () => (
    <DirectoryClientProvider directory={() => WORKSPACE}>
      <ConversationsProvider>
        <ModelCatalogProvider>
          <TurnSetupProvider>
            <OfferedAgents
              report={(agents, turnSetup) => {
                setup = turnSetup
                setOffered(() => agents)
              }}
            />
          </TurnSetupProvider>
        </ModelCatalogProvider>
      </ConversationsProvider>
    </DirectoryClientProvider>
  )
  mounted.push(
    render(
      () => (
        <EngineStack engine={engine}>
          <MemoryRouter history={history}>
            <Route path="/:dir" component={ScopedProbe} />
          </MemoryRouter>
        </EngineStack>
      ),
      host,
    ),
  )
  const agents = await settled(offered)
  if (!setup) throw new Error("the turn setup was never mounted")
  return { agents, engine, turnSetup: setup }
}

async function settled(read: () => Offered | undefined): Promise<Offered> {
  const deadline = Date.now() + 5_000
  while (Date.now() < deadline) {
    const value = read()
    if (value !== undefined) return value
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error("the turn setup never offered an agent list")
}

const namesOf = (agents: Offered) => agents.map((agent) => agent.name)

describe("composer agent offer", () => {
  test("offers the engine's managed agents with their descriptions", async () => {
    const { agents, engine } = await offeredAgents()
    const asked = engine.received().filter((request) => request.operationId === "listAgentProfiles")
    expect(asked.length).toBeGreaterThan(0)
    expect(asked.every((request) => request.headers["x-ellmgate-workspace"] === encodeURIComponent(WORKSPACE))).toBe(
      true,
    )
    const offered = agents.map((agent) => ({
      name: agent.name,
      description: agent.description,
      managed: agent.managed,
    }))
    expect(offered).toEqual([
      { name: REVIEWER.name, description: REVIEWER.description, managed: true },
      { name: TRIAGE.name, description: TRIAGE.description, managed: true },
    ])
  })

  test("does not offer a subagent-only agent as the main agent", async () => {
    const { agents } = await offeredAgents()
    expect(namesOf(agents)).not.toContain(SCOUT.name)
  })

  test("offers both primary and all-mode agents as the main agent", async () => {
    const { agents } = await offeredAgents()
    expect(agents.map((agent) => agent.mode)).toEqual(["primary", "all"])
    expect(namesOf(agents)).toEqual([REVIEWER.name, TRIAGE.name])
  })

  test("does not offer a hidden agent", async () => {
    const { agents } = await offeredAgents()
    expect(namesOf(agents)).not.toContain(VAULT.name)
    expect(agents.some((agent) => agent.hidden === true)).toBe(false)
  })
})

describe("engine default agent for Desktop", () => {
  test("a new session uses the engine's default agent and requests no agent until the user chooses one", async () => {
    const { turnSetup } = await offeredAgents(DESKTOP_DEFAULT_CASE, DEFAULTED_ROSTER)
    expect(namesOf(turnSetup.agent.list())).toEqual([REVIEWER.name, TRIAGE.name])
    expect(turnSetup.agent.current()?.name).toBe(TRIAGE.name)
    expect(turnSetup.agent.requested()).toBeUndefined()
  })

  test("choosing another agent requests it, and choosing the engine default again clears the choice", async () => {
    const { turnSetup } = await offeredAgents(DESKTOP_DEFAULT_CASE, DEFAULTED_ROSTER)
    turnSetup.agent.set(REVIEWER.name)
    expect(turnSetup.agent.current()?.name).toBe(REVIEWER.name)
    expect(turnSetup.agent.requested()).toBe(REVIEWER.name)
    turnSetup.agent.set(TRIAGE.name)
    expect(turnSetup.agent.current()?.name).toBe(TRIAGE.name)
    expect(turnSetup.agent.requested()).toBeUndefined()
  })

  test("stepping through agents starts from the engine default", async () => {
    const { turnSetup } = await offeredAgents(DESKTOP_DEFAULT_CASE, DEFAULTED_ROSTER)
    turnSetup.agent.move(1)
    expect(turnSetup.agent.current()?.name).toBe(REVIEWER.name)
    expect(turnSetup.agent.requested()).toBe(REVIEWER.name)
  })
})
