import { describe, expect, it, mock } from "bun:test"
import { render } from "svelte/server"
import { registerSvelteSsr } from "../../../../test-support/svelte-ssr.ts"

registerSvelteSsr()

mock.module("#lib/stores/toast.svelte.ts", () => ({ addToast: () => {} }))

const { default: WorkspaceMemorySection } = await import("./WorkspaceMemorySection.svelte")
const { default: ContextSessionsHelpSheet } = await import("./ContextSessionsHelpSheet.svelte")

describe("WorkspaceMemorySection", () => {
  const html = render(WorkspaceMemorySection).body

  it("renders every workspace memory setting as a labelled row", () => {
    for (const id of [
      "workspace-memory-enabled",
      "workspace-memory-retention",
      "workspace-memory-cap",
      "workspace-memory-halls",
      "workspace-memory-digest",
    ]) {
      expect(html).toContain(`<label for="${id}"`)
      expect(html).toContain(`id="${id}"`)
    }
  })

  it("puts its own save button after every setting", () => {
    const save = html.indexOf('data-testid="workspace-memory-save"')
    expect(save).toBeGreaterThan(html.indexOf('id="workspace-memory-digest"'))
    expect(html).toContain("Saves workspace memory only.")
    expect(html).toContain("Save workspace memory")
  })
})

describe("ContextSessionsHelpSheet", () => {
  const html = render(ContextSessionsHelpSheet, { props: { open: true } }).body

  it("explains the scope chips, saving and deletion", () => {
    expect(html).toContain("All apps")
    expect(html).toContain("Desktop, terminal, VS Code")
    expect(html).toContain("Workspace memory</strong> has its own save button")
    expect(html).toContain("cannot be recovered")
    expect(html).toContain("Earlier messages were summarised to")
  })
})
