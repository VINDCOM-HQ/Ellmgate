import { describe, expect, it, mock } from "bun:test"
import { render } from "svelte/server"
import { registerSvelteSsr } from "../../../test-support/svelte-ssr.ts"

registerSvelteSsr()
mock.module("#lib/stores/toast.svelte.ts", () => ({ addToast: () => {} }))
const { default: ImprovementTargetingCard } = await import("./ImprovementTargetingCard.svelte")

const ROLE = "c1000000-0000-4000-8000-000000000001"

function card(props: Record<string, unknown> = {}): string {
  return render(ImprovementTargetingCard, {
    props: {
      stored: null,
      agentNames: ["build", "hr-helper"],
      targets: { users: [], roles: [{ id: ROLE, label: "HR" }], departments: [] },
      canManage: true,
      ...props,
    },
  }).body
}

describe("ImprovementTargetingCard", () => {
  it("explains in plain words that the loop obeys policy and spend ceilings", () => {
    const html = card()
    expect(html).toContain("Every try runs under the person's own policy")
    expect(html).toContain("spend ceiling per task, and gateway budgets still apply")
    expect(html).not.toContain("Keep lessons")
  })

  it("shows selected agents, lessons and the audience when the loop is on", () => {
    const html = card({ stored: { policy: { agents: ["hr-helper"], lessons: true }, audience: { roleIds: [ROLE] } } })
    expect(html).toMatch(/chip-toggle font-mono chip-toggle-active[^>]*>\s*<input[^>]*checked[^>]*>\s*hr-helper/)
    expect(html).toContain("Keep lessons")
    expect(html).toContain(">HR<")
    expect(html).toContain("Save improvement settings")
  })

  it("is read only without manage_ai and lists no people", () => {
    const html = card({ canManage: false, stored: { policy: { agents: "all", lessons: false }, audience: { roleIds: [ROLE] } } })
    expect(html).toContain("Read only. Changing the improvement loop needs the Manage AI permission.")
    expect(html).toContain("1 role")
    expect(html).not.toContain("Save improvement settings")
  })
})
