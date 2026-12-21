import { describe, expect, it } from "bun:test"
import { render } from "svelte/server"
import { registerSvelteSsr } from "../../../test-support/svelte-ssr.ts"
import { defaultIntegrationKeyFilterState } from "#lib/integration-access-key-filters.ts"

registerSvelteSsr()
const { default: Toolbar } = await import("#lib/components/integration-access-keys/IntegrationKeyFilters.svelte")

describe("integration key filter toolbar", () => {
  it("renders the shared filter bar with every filter as a menu pill", () => {
    const html = render(Toolbar, { props: { filters: defaultIntegrationKeyFilterState(), roles: [], users: [], count: 2, total: 2 } }).body
    for (const text of ['class="filter-bar"', 'role="search"', "Search integration keys", 'aria-haspopup="listbox"', "Status", "Role", "Assigned user", "Model access", "IP allowlist", "Platform (A–Z)", "2 keys"]) expect(html).toContain(text)
    expect(html).not.toContain("<select")
    expect(html).not.toContain("filter-pill-active")
    expect(html).not.toContain("Clear all")
  })

  it("shows active filters on their pills and clear-all only for active filters", () => {
    const html = render(Toolbar, { props: { filters: { ...defaultIntegrationKeyFilterState(), roleFilter: "r1", ipAllowlistFilter: "with" }, roles: [{ id: "r1", name: "Operator" }], users: [], count: 1, total: 3 } }).body
    expect(html).toContain('aria-label="Clear Role filter"')
    expect(html).toContain("Operator")
    expect(html).toContain('aria-label="Clear IP allowlist filter"')
    expect(html).toContain("Has IP allowlist")
    expect(html).toContain("Clear all")
    expect(html).toContain("1 of 3 keys")
  })
})
