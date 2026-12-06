import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const LAYOUT = readFileSync(join(import.meta.dir, "+layout.svelte"), "utf8")

describe("root layout and the error page", () => {
  it("lets the error page render for an unknown path instead of the access-denied state", () => {
    expect(LAYOUT).toContain("const showAccessDenied = $derived(data.pageAccessDenied && !page.error)")
    expect(LAYOUT).toMatch(/\{#if showAccessDenied\}/)
    expect(LAYOUT).not.toMatch(/\{#if data\.pageAccessDenied\}/)
  })
})
