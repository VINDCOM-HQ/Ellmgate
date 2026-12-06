import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const PAGE = readFileSync(join(import.meta.dir, "+error.svelte"), "utf8")

describe("+error.svelte support reference", () => {
  it("renders the request id from page.error as a support reference only when present", () => {
    expect(PAGE).toContain('import { page } from "$app/state"')
    expect(PAGE).toContain("page.error?.requestId")
    expect(PAGE).not.toContain("$page")
    expect(PAGE).toMatch(/\{#if requestId\}/)
    expect(PAGE).toContain("Support reference")
    expect(PAGE).toContain('data-testid="error-request-id"')
  })

  it("uses semantic design tokens rather than raw colours for the reference", () => {
    const start = PAGE.indexOf("{#if requestId}")
    const reference = PAGE.slice(start, PAGE.indexOf("{/if}", start))
    expect(reference).toContain("var(--ellmgate-text-secondary)")
    expect(reference).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(reference).not.toMatch(/\b(?:text|bg)-(?:red|gray|slate|zinc)-\d{2,3}\b/)
  })
})
