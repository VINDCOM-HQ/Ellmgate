import { describe, expect, it, mock } from "bun:test"
import { render } from "svelte/server"
import { registerSvelteSsr } from "../../../test-support/svelte-ssr.ts"
import { GETTING_STARTED_TASK_DEFINITIONS, type GettingStartedTask } from "#lib/getting-started/tasks.ts"

registerSvelteSsr()

const appPage: { data: Record<string, unknown>; url: URL } = {
  data: {},
  url: new URL("http://localhost/getting-started"),
}

mock.module("$app/state", () => ({ page: appPage }))
mock.module("$app/navigation", () => ({
  afterNavigate: () => undefined,
}))
mock.module("#lib/stores/getting-started-ui.svelte.ts", () => ({
  getGettingStartedUiState: () => ({
    checklistModalOpen: false,
    openChecklistModal: () => undefined,
    closeChecklistModal: () => undefined,
    setChecklistModalOpen: () => undefined,
  }),
}))

const { default: GettingStartedPage } = await import("./+page.svelte")

function task(id: string): GettingStartedTask {
  const definition = GETTING_STARTED_TASK_DEFINITIONS.find((entry) => entry.id === id)
  if (!definition) throw new Error(`unknown task ${id}`)
  return { ...definition, status: "pending" }
}

describe("getting started page", () => {
  it("renders exactly the tasks its load returned and none of the others", () => {
    const returned = [task("models"), task("mcp")]
    appPage.data = {
      gettingStarted: {
        tasks: returned,
        summary: { total: 2, complete: 0, requiredTotal: 1, requiredComplete: 0 },
        setupComplete: false,
        userState: { checklistDismissed: false },
      },
      user: { displayName: "Avery", email: "avery@example.com" },
    }

    const body = render(GettingStartedPage).body

    for (const shown of returned) {
      expect(body).toContain(shown.title)
      expect(body).toContain(`href="${shown.href}"`)
    }
    const withheld = GETTING_STARTED_TASK_DEFINITIONS.filter((entry) => !returned.some((shown) => shown.id === entry.id))
    expect(withheld.length).toBeGreaterThan(0)
    for (const hidden of withheld) {
      expect(body).not.toContain(hidden.title)
    }
  })

  it("tells a person with no setup task to act on that the checklist has nothing for them", () => {
    appPage.data = {
      gettingStarted: {
        tasks: [],
        summary: { total: 0, complete: 0, requiredTotal: 0, requiredComplete: 0 },
        setupComplete: true,
        userState: { checklistDismissed: false },
      },
      user: { displayName: "Avery", email: "avery@example.com" },
    }

    const body = render(GettingStartedPage).body

    expect(body).toContain("No setup steps need you")
    expect(body).toContain("Each step is shown only to people whose role lets them carry it out.")
    for (const hidden of GETTING_STARTED_TASK_DEFINITIONS) {
      expect(body).not.toContain(hidden.title)
    }
    expect(body).not.toContain("—")
  })
})
