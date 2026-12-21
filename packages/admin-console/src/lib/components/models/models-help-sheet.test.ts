import { describe, expect, it } from "bun:test"
import { render } from "svelte/server"
import { registerSvelteSsr } from "../../../../test-support/svelte-ssr.ts"

registerSvelteSsr()

const { default: ModelsHelpSheet } = await import("./ModelsHelpSheet.svelte")

function helpSheet(): string {
  return render(ModelsHelpSheet, { props: { open: true } }).body
}

describe("models help sheet", () => {
  it("explains the difference between chat and embeddings models", () => {
    const html = helpSheet()
    expect(html).toContain('data-testid="models-help-model-types"')
    expect(html).toContain("Chat and embeddings models")
    expect(html).toContain("writes replies")
    expect(html).toContain("turns text into a list of numbers that captures its meaning")
    expect(html).toContain("It never writes a reply")
  })

  it("names what uses an embeddings model and when one is needed", () => {
    const html = helpSheet()
    expect(html).toContain("semantic search")
    expect(html).toContain("Without one, the wiki searches by keywords.")
    expect(html).toContain("<code>/v1/embeddings</code>")
    expect(html).toContain("A key limited to chosen models can only choose chat models.")
    expect(html).toContain("You only need an embeddings model if you use one of these.")
  })
})
