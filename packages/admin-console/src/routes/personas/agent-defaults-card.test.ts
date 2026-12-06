import { describe, expect, it, mock } from "bun:test"
import { render } from "svelte/server"
import { registerSvelteSsr } from "../../../test-support/svelte-ssr.ts"
import { defaultAgentChoices, isAssignableDefault } from "#lib/agent-defaults.ts"

registerSvelteSsr()

mock.module("#lib/stores/toast.svelte.ts", () => ({ addToast: () => {} }))

const { default: AgentDefaultsCard } = await import("./AgentDefaultsCard.svelte")

const personas = [
  { name: "reviewer", mode: "primary", enabled: true },
  { name: "writer", mode: "all", enabled: true },
  { name: "helper", mode: "subagent", enabled: true },
  { name: "retired", mode: "primary", enabled: false },
  { name: "assistant", mode: "primary", enabled: true },
]

type CardProps = {
  disabledNativeAgents?: string[]
  defaultAgents?: Record<string, string>
  defaultPersonaName?: string | null
}

function card(props: CardProps = {}): string {
  return render(AgentDefaultsCard, {
    props: {
      personas,
      defaultPersonaName: props.defaultPersonaName ?? null,
      consoleAssistantPersonaName: "assistant",
      disabledNativeAgents: props.disabledNativeAgents ?? [],
      defaultAgents: props.defaultAgents ?? {},
    },
  }).body
}

function optionsOf(body: string, app: string): string[] {
  const start = body.indexOf(`id="default-agent-${app}"`)
  const select = body.slice(start, body.indexOf("</select>", start))
  return [...select.matchAll(/<option[^>]*value="([^"]*)"/g)].map((match) => match[1] ?? "")
}

describe("default agent choices", () => {
  it("offers enabled primary-facing personas and enabled built-in primaries only", () => {
    expect(defaultAgentChoices(personas, [], "assistant")).toEqual(["build", "plan", "reviewer", "writer"])
    expect(defaultAgentChoices(personas, ["plan"], "assistant")).toEqual(["build", "reviewer", "writer"])
  })

  it("never assigns a subagent, a disabled persona, the console assistant or a sub-agent built-in", () => {
    for (const name of ["helper", "retired", "assistant", "general", "explore", "ghost"]) {
      expect(isAssignableDefault(name, personas, [], "assistant")).toBe(false)
    }
    expect(isAssignableDefault("build", personas, ["build"], "assistant")).toBe(false)
    expect(isAssignableDefault("reviewer", personas, [], "assistant")).toBe(true)
  })
})

describe("AgentDefaultsCard", () => {
  it("renders one default selector per app with the organisation default first", () => {
    const body = card()
    for (const [app, label] of [
      ["desktop", "Desktop"],
      ["tui", "Terminal (TUI)"],
      ["vscode", "VS Code"],
      ["webui", "Web chat"],
      ["bots", "Bots"],
    ]) {
      expect(body).toContain(`for="default-agent-${app}"`)
      expect(body).toContain(label)
      expect(optionsOf(body, app)).toEqual(["", "build", "plan", "reviewer", "writer"])
    }
    expect(body).toContain("Organisation default")
  })

  it("drops a disabled built-in from the choices and shows it switched off", () => {
    const body = card({ disabledNativeAgents: ["plan"] })
    expect(optionsOf(body, "tui")).toEqual(["", "build", "reviewer", "writer"])
    expect(body).toContain('aria-label="Toggle plan"')
  })

  it("keeps a stored default that is no longer assignable visible as unavailable", () => {
    const body = card({ defaultAgents: { vscode: "retired" } })
    expect(optionsOf(body, "vscode")).toEqual(["", "build", "plan", "reviewer", "writer", "retired"])
    expect(body).toContain("retired (unavailable)")
    expect(optionsOf(body, "desktop")).not.toContain("retired")
  })

  it("preselects each app's stored default", () => {
    const body = card({ defaultAgents: { tui: "reviewer" } })
    const start = body.indexOf('id="default-agent-tui"')
    const select = body.slice(start, body.indexOf("</select>", start))
    expect(select).toMatch(/<option[^>]*value="reviewer"[^>]*selected/)
    const desktop = body.slice(body.indexOf('id="default-agent-desktop"'), body.indexOf('id="default-agent-tui"'))
    expect(desktop).toMatch(/<option[^>]*value=""[^>]*selected/)
  })

  it("names the organisation fallback persona in the help text", () => {
    expect(card({ defaultPersonaName: "reviewer" })).toContain("(reviewer)")
  })

  it("explains that the organisation's own personas come before the built-in agents", () => {
    expect(card({})).toContain("only then a built-in agent")
  })
})
