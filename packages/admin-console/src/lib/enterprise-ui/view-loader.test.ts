import { describe, expect, it } from "bun:test"
import type { Component } from "svelte"
import type { ConsoleViewRegistry } from "@vindcom/platform-core/enterprise-contracts/console-views"
import { isHttpError } from "@sveltejs/kit"
import {
  createEnterpriseViewLoader,
  ENTERPRISE_VIEW_LOAD_FAILED_MESSAGE,
  ENTERPRISE_VIEW_LOAD_FAILED_STATUS,
} from "./view-loader.ts"

type Props = { readonly title: string }
type Views = { home: Props; detail: Props }

const homeView: Component<Props> = () => ({})
const detailView: Component<Props> = () => ({})

function registry(overrides: Partial<ConsoleViewRegistry<Views>> = {}): ConsoleViewRegistry<Views> {
  return {
    home: async () => ({ default: homeView }),
    detail: async () => ({ default: detailView }),
    ...overrides,
  }
}

function countingImporter(results: ReadonlyArray<() => Promise<ConsoleViewRegistry<Views>>>) {
  const state = { calls: 0 }
  const importer = async (): Promise<ConsoleViewRegistry<Views>> => {
    const next = results[Math.min(state.calls, results.length - 1)]
    state.calls += 1
    if (!next) throw new Error("no importer result")
    return next()
  }
  return { importer, state }
}

describe("createEnterpriseViewLoader", () => {
  it("resolves the view component for a registered key", async () => {
    const load = createEnterpriseViewLoader<Views>(async () => registry())
    expect(await load("home")).toBe(homeView)
    expect(await load("detail")).toBe(detailView)
  })

  it("resolves null when the Enterprise module is absent", async () => {
    const load = createEnterpriseViewLoader<Views>(async () => {
      throw new Error("Cannot find module /repo/premium/secret/path.ts")
    })
    expect(await load("home")).toBeNull()
  })

  it("imports the registry once and reuses it", async () => {
    const { importer, state } = countingImporter([async () => registry()])
    const load = createEnterpriseViewLoader<Views>(importer)
    await load("home")
    await load("detail")
    await Promise.all([load("home"), load("detail")])
    expect(state.calls).toBe(1)
  })

  it("retries the import after a failure and then succeeds", async () => {
    const { importer, state } = countingImporter([
      async () => {
        throw new Error("chunk failed")
      },
      async () => registry(),
    ])
    const load = createEnterpriseViewLoader<Views>(importer)
    expect(await load("home")).toBeNull()
    expect(await load("home")).toBe(homeView)
    expect(state.calls).toBe(2)
  })

  it("resolves null for a key the registry does not provide", async () => {
    const partial: Partial<ConsoleViewRegistry<Views>> = { home: async () => ({ default: homeView }) }
    const load = createEnterpriseViewLoader<Views>(async () => partial)
    expect(await load("detail")).toBeNull()
  })

  it("answers a retryable 503 without the chunk path when a present view fails to load", async () => {
    const load = createEnterpriseViewLoader<Views>(async () =>
      registry({
        detail: async () => {
          throw new Error("Failed to fetch dynamically imported module /assets/detail.js")
        },
      }),
    )
    const failure: unknown = await load("detail").then(
      () => null,
      (cause: unknown) => cause,
    )
    expect(isHttpError(failure, ENTERPRISE_VIEW_LOAD_FAILED_STATUS)).toBe(true)
    expect(JSON.stringify(failure)).not.toContain("/assets/detail.js")
    expect(isHttpError(failure) ? failure.body.message : "").toBe(ENTERPRISE_VIEW_LOAD_FAILED_MESSAGE)
    expect(await load("home")).toBe(homeView)
  })
})
