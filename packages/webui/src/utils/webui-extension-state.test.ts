import { describe, expect, it } from "bun:test"
import { createRoot } from "solid-js"
import type { WebuiEnterpriseExtension } from "@vindcom/platform-core/enterprise-contracts/webui-extension"
import { createWebuiExtensionState } from "./webui-extension-state"

const extension: WebuiEnterpriseExtension = {
  routes: [],
  ComposerToolsSection: () => null,
  ComposerIndicator: () => null,
  sidebarLinks: [],
  toolPreferences: () => ({}),
}

function deferred<T>() {
  let resolve: (value: T) => void = () => undefined
  let reject: (reason: unknown) => void = () => undefined
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function withState<T>(run: (dispose: () => void) => T): T {
  return createRoot((dispose) => run(dispose))
}

describe("createWebuiExtensionState", () => {
  it("starts unsettled with no extension so the page can render at once", () => {
    const pending = deferred<WebuiEnterpriseExtension | null>()
    withState((dispose) => {
      const state = createWebuiExtensionState(() => pending.promise)
      expect(state.extension()).toBeNull()
      expect(state.settled()).toBe(false)
      dispose()
    })
  })

  it("publishes a slow extension whenever its import resolves", async () => {
    const pending = deferred<WebuiEnterpriseExtension | null>()
    const state = withState(() => createWebuiExtensionState(() => pending.promise))
    await Bun.sleep(5)
    expect(state.settled()).toBe(false)
    pending.resolve(extension)
    await pending.promise
    await Promise.resolve()
    expect(state.extension()).toBe(extension)
    expect(state.settled()).toBe(true)
  })

  it("settles with no extension when the package is absent", async () => {
    const state = withState(() => createWebuiExtensionState(async () => null))
    await Bun.sleep(0)
    expect(state.extension()).toBeNull()
    expect(state.settled()).toBe(true)
  })

  it("settles with no extension if the loader itself rejects", async () => {
    const state = withState(() => createWebuiExtensionState(() => Promise.reject(new Error("boom"))))
    await Bun.sleep(0)
    expect(state.extension()).toBeNull()
    expect(state.settled()).toBe(true)
  })
})
