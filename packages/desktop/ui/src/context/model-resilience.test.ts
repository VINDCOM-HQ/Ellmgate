import { describe, expect, test } from "bun:test"
import { batch, createRoot, createSignal } from "solid-js"
import { createModelResilience } from "./model-resilience"
import type { ModelKey, ModelRef, ModelReplacement } from "./model-availability"

type Provider = { id: string; name: string; models: { id: string; name: string }[] }

const provider = (id: string, ...models: string[]): Provider => ({
  id,
  name: id,
  models: models.map((model) => ({ id: model, name: model.toUpperCase() })),
})

function setup(initial: { providers: Provider[]; selected?: ModelKey; configured?: string; loaded?: boolean }) {
  return createRoot((dispose) => {
    const [providers, setProviders] = createSignal(initial.providers)
    const [selected, setSelected] = createSignal<ModelKey | undefined>(initial.selected)
    const [loaded, setLoaded] = createSignal(initial.loaded ?? true)
    const [directory, setDirectory] = createSignal("/a")
    const [configured, setConfigured] = createSignal(initial.configured)
    const reloads: string[] = []
    const events: ModelReplacement[] = []

    const find = (key: ModelKey): ModelRef | undefined => {
      const model = providers()
        .find((p) => p.id === key.providerId)
        ?.models.find((entry) => entry.id === key.modelId)
      return model ? { providerId: key.providerId, modelId: model.id, name: model.name } : undefined
    }
    const isOffered = (key: ModelKey) => !!find(key)
    const current = () => {
      const pick = selected()
      if (pick && isOffered(pick)) return find(pick)
      const first = providers()[0]
      const model = first?.models[0]
      return first && model ? find({ providerId: first.id, modelId: model.id }) : undefined
    }

    const resilience = createModelResilience({
      directory,
      loaded,
      reload: () => reloads.push(directory()),
      providers,
      configured,
      isOffered,
      find,
      current,
      select: setSelected,
    })
    resilience.replaced.listen((event) => events.push(event))

    return {
      resilience,
      setProviders,
      setSelected,
      setLoaded,
      setDirectory,
      setConfigured,
      selected,
      reloads,
      events,
      dispose,
    }
  })
}

describe("createModelResilience", () => {
  test("replaces a removed selection with the configured deployment default and announces it", () => {
    const h = setup({
      providers: [provider("gw", "opus", "sonnet", "haiku")],
      selected: { providerId: "gw", modelId: "opus" },
      configured: "gw/sonnet",
    })
    h.setProviders([provider("gw", "haiku", "sonnet")])
    expect(h.selected()).toEqual({ providerId: "gw", modelId: "sonnet" })
    expect(h.events).toEqual([
      {
        removed: { providerId: "gw", modelId: "opus", name: "OPUS" },
        replacement: { providerId: "gw", modelId: "sonnet", name: "SONNET" },
      },
    ])
    h.dispose()
  })

  test("keeps the selection while the deployment still offers it", () => {
    const h = setup({ providers: [provider("gw", "opus", "sonnet")], selected: { providerId: "gw", modelId: "opus" } })
    h.setProviders([provider("gw", "opus")])
    expect(h.selected()).toEqual({ providerId: "gw", modelId: "opus" })
    expect(h.events).toEqual([])
    h.dispose()
  })

  test("an empty provider list does not wipe the selection or announce a removal", () => {
    const h = setup({ providers: [provider("gw", "opus")], selected: { providerId: "gw", modelId: "opus" } })
    h.setProviders([])
    expect(h.events).toEqual([])
    expect(h.selected()).toEqual({ providerId: "gw", modelId: "opus" })
    h.setProviders([provider("gw", "opus")])
    expect(h.events).toEqual([])
    h.dispose()
  })

  test("does not revalidate while config_pending blocks sending", () => {
    const h = setup({ providers: [provider("gw", "opus", "sonnet")], selected: { providerId: "gw", modelId: "opus" } })
    h.resilience.markConfigPending()
    expect(h.resilience.sendBlock()).toBe("config_pending")
    expect(h.reloads).toEqual(["/a"])
    h.setProviders([provider("gw", "sonnet")])
    expect(h.events).toEqual([])
    h.setLoaded(false)
    h.setLoaded(true)
    expect(h.resilience.sendBlock()).toBeUndefined()
    expect(h.events).toHaveLength(1)
    h.dispose()
  })

  test("a directory switch neither compares baselines across directories nor carries config_pending", () => {
    const h = setup({ providers: [provider("gw", "opus")], selected: { providerId: "gw", modelId: "opus" } })
    h.resilience.markConfigPending()
    batch(() => {
      h.setDirectory("/b")
      h.setProviders([provider("other", "x1")])
    })
    expect(h.resilience.sendBlock()).toBeUndefined()
    expect(h.events).toEqual([])
    expect(h.selected()).toEqual({ providerId: "gw", modelId: "opus" })
    h.dispose()
  })

  test("blocks sending until the first load only", () => {
    const h = setup({ providers: [provider("gw", "opus")], loaded: false })
    expect(h.resilience.sendBlock()).toBe("config_loading")
    h.setLoaded(true)
    expect(h.resilience.sendBlock()).toBeUndefined()
    h.setLoaded(false)
    expect(h.resilience.sendBlock()).toBeUndefined()
    h.dispose()
  })

  test("resolves only models the deployment offers", () => {
    const h = setup({ providers: [provider("gw", "opus")] })
    expect(h.resilience.resolve({ providerId: "gw", modelId: "opus" })).toEqual({
      providerId: "gw",
      modelId: "opus",
      name: "OPUS",
    })
    expect(h.resilience.resolve({ providerId: "gw", modelId: "hidden" })).toBeUndefined()
    h.dispose()
  })
})
