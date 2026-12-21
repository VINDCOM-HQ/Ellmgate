import { describe, expect, it } from "bun:test"
import { render } from "svelte/server"
import { registerSvelteSsr } from "../../../../test-support/svelte-ssr.ts"

registerSvelteSsr()
const { default: Note } = await import("./EditionLimitNote.svelte")
const { default: Paused } = await import("./PausedBadge.svelte")

const usage = (count: number, limit: number | null, resource: "models" | "policies" = "models") => ({
  edition: limit === null ? ("enterprise" as const) : ("community" as const),
  resource,
  limit,
  count,
  pausedIds: [],
})

describe("EditionLimitNote", () => {
  it("renders nothing in Enterprise or before the usage loads", () => {
    expect(render(Note, { props: { usage: usage(9, null) } }).body).not.toContain("edition-limit-note")
    expect(render(Note, { props: { usage: null } }).body).not.toContain("edition-limit-note")
  })

  it("shows usage alone under the limit", () => {
    const html = render(Note, { props: { usage: usage(2, 3) } }).body
    expect(html).toContain("2 of 3 models")
    expect(html).not.toContain("/license#license-activation")
  })

  it("explains the limit once with one activation link at the limit", () => {
    const html = render(Note, { props: { usage: usage(5, 5, "policies") } }).body
    expect(html).toContain("5 of 5 policies")
    expect(html).toContain("Community Edition includes up to 5 policies. Every existing one stays enforced.")
    expect(html).toContain('href="/license#license-activation"')
    expect(html.match(/license-activation/g)?.length).toBe(1)
  })
})

describe("PausedBadge", () => {
  it("names the paused state and the limit", () => {
    const html = render(Paused, { props: { resource: "customPersonas", limit: 2 } }).body
    expect(html).toContain("Paused")
    expect(html).toContain("Over the Community limit of 2 custom personas")
    expect(html).toContain('title="Paused: over the Community limit of 2 custom personas"')
  })
})
