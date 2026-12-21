import { describe, expect, it } from "bun:test"
import { render } from "svelte/server"
import { registerSvelteSsr } from "../../../../test-support/svelte-ssr.ts"

registerSvelteSsr()

const { default: UsagePersonaNote } = await import("./UsagePersonaNote.svelte")

describe("UsagePersonaNote", () => {
  it("says that engine client persona attribution is reported by the client", () => {
    const html = render(UsagePersonaNote).body
    expect(html).toContain('data-testid="usage-persona-note"')
    expect(html).toContain("Desktop, TUI, VS Code and the console record the persona that answered.")
    expect(html).toContain(
      "Desktop, TUI and VS Code report the persona themselves and the gateway records the name as sent, so their attribution is client-reported, not verified.",
    )
    expect(html).toContain("counts under Not attributed")
  })
})
