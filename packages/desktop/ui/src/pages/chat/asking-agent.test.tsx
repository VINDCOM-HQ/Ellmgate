import { afterEach, describe, expect, test } from "bun:test"
import { render } from "solid-js/web"
import { dict as en } from "@/i18n/en"
import { AskingAgent } from "./asking-agent"

const mounted: (() => void)[] = []

afterEach(() => {
  mounted.splice(0).forEach((dispose) => dispose())
  document.body.innerHTML = ""
})

const translate = (key: string, vars?: Record<string, string | number | boolean>) =>
  (en as Record<string, string>)[key]?.replace(/{{\s*(\w+)\s*}}/g, (_, name: string) => String(vars?.[name] ?? "")) ??
  key

function mount(agent: string | undefined) {
  const host = document.createElement("div")
  document.body.appendChild(host)
  mounted.push(render(() => <AskingAgent agent={agent} t={translate} />, host))
  return host
}

describe("asking agent label", () => {
  test("says which sub-agent asked", () => {
    const label = mount("explore").querySelector('[data-slot="asking-agent"]')
    expect(label?.textContent).toBe("Asked by the explore sub-agent")
  })

  test("puts a decorative dot in the agent's role colour before the name", () => {
    const dot = mount("plan").querySelector<HTMLElement>('[data-component="agent-dot"]')
    expect(dot?.getAttribute("aria-hidden")).toBe("true")
    expect(dot?.style.getPropertyValue("--agent-dot-fill")).toBe("var(--agent-plan)")
  })

  test("renders nothing for the open session's own request", () => {
    expect(mount(undefined).textContent).toBe("")
  })
})
