import { describe, expect, test } from "bun:test"
import { connectEngine } from "@ellmgate-ai/sdk"
import { createFakeEngine } from "@ellmgate-ai/sdk/testing"
import { createRoot } from "solid-js"
import { createStore } from "solid-js/store"
import { bootstrapGlobal } from "./bootstrap"
import { emptyPath, emptyProviders } from "./directory-state"
import type { GlobalState } from "./types"

function emptyGlobalState(): GlobalState {
  return { ready: false, path: emptyPath(), project: [], config: undefined, provider: emptyProviders() }
}

async function refreshTwice() {
  const engine = createFakeEngine()
  const globalSDK = connectEngine({ baseUrl: engine.baseUrl, fetch: engine.fetch, throwOnError: true })
  const [store, setGlobalStore] = createRoot(() => createStore<GlobalState>(emptyGlobalState()))
  const input = {
    globalSDK,
    connectErrorTitle: "connect",
    connectErrorDescription: "connect",
    requestFailedTitle: "failed",
    unknownErrorText: "unknown",
    setGlobalStore,
  }
  await bootstrapGlobal(input)
  const first = { project: store.project[0], provider: store.provider[0], path: store.path }
  await bootstrapGlobal(input)
  return { store, first }
}

describe("bootstrapGlobal refresh", () => {
  test("keeps unchanged projects as the same objects so the sidebar rows stay mounted", async () => {
    const { store, first } = await refreshTwice()
    expect(store.project.length).toBeGreaterThan(0)
    expect(store.project[0]).toBe(first.project)
  })

  test("keeps unchanged providers and workspace paths as the same objects", async () => {
    const { store, first } = await refreshTwice()
    expect(store.provider.length).toBeGreaterThan(0)
    expect(store.provider[0]).toBe(first.provider)
    expect(store.path).toBe(first.path)
  })
})
