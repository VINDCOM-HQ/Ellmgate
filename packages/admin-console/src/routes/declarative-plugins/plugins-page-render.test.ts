import { afterAll, describe, expect, it, mock } from "bun:test"
import { render } from "svelte/server"
import { registerSvelteSsr } from "../../../test-support/svelte-ssr.ts"

mock.module("$app/state", () => ({ page: { url: new URL("https://console.example.test/declarative-plugins"), data: { branding: { appName: "Fixture" } } } }))
mock.module("$app/navigation", () => ({ beforeNavigate: () => {}, goto: async () => {} }))
mock.module("#lib/stores/toast.svelte.ts", () => ({ addToast: () => {} }))
registerSvelteSsr()
const { default: Plugins } = await import("./+page.svelte")

describe("Plugins route rendering", () => {
  it("renders the list route without a server exception", () => {
    expect(render(Plugins).body).toContain("Add Plugin")
  })
})

afterAll(() => mock.restore())
