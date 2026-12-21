import { describe, expect, it, mock } from "bun:test"
import { render } from "svelte/server"
import { registerSvelteSsr } from "../../../test-support/svelte-ssr.ts"

registerSvelteSsr()
mock.module("#lib/stores/toast.svelte.ts", () => ({ addToast: () => {} }))
const { default: BuiltInAgentsCard } = await import("./BuiltInAgentsCard.svelte")

const KEPT = "e1000000-0000-4000-8000-000000000033"

function card(props: Record<string, unknown> = {}): string {
  return render(BuiltInAgentsCard, {
    props: {
      personas: [{ id: KEPT, name: "code-review", enabled: true, formerBuiltIn: true }],
      availability: { spec: { apps: ["tui"] } },
      canSwitch: true,
      disabledNativeAgents: ["documentation"],
      ...props,
    },
  }).body
}

describe("BuiltInAgentsCard", () => {
  it("lists all eleven built-in agents with where they are available", () => {
    const html = card()
    for (const name of ["build", "plan", "spec", "harness", "general", "explore", "orchestrator", "security-review", "code-review", "test-writer", "documentation"]) {
      expect(html).toContain(`href="/personas/built-in/${name}"`)
    }
    expect(html).toContain("Terminal (TUI); Everyone")
  })

  it("switches every one of the eleven built-ins, former console seeds, spec and harness included", () => {
    const html = card()
    for (const name of ["build", "plan", "spec", "harness", "general", "explore", "orchestrator", "security-review", "code-review", "test-writer", "documentation"]) {
      expect(html).toContain(`aria-label="Switch ${name} on or off"`)
    }
    expect(html).toMatch(/aria-checked="false"[^>]*aria-label="Switch documentation on or off"/)
  })

  it("links to a kept custom copy that still uses a built-in's name", () => {
    expect(card()).toContain(`href="/personas/${KEPT}"`)
    expect(card({ personas: [{ id: KEPT, name: "code-review", enabled: false, formerBuiltIn: true }] })).not.toContain(`href="/personas/${KEPT}"`)
  })

  it("leaves the switches out for a reader who cannot change them", () => {
    const html = card({ canSwitch: false })
    expect(html).not.toContain('role="switch"')
    expect(html).toContain("Read only. Switching built-in agents needs the Manage the platform permission.")
  })
})
