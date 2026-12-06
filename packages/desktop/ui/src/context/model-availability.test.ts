import { describe, expect, test } from "bun:test"
import { batch, createRoot, createSignal } from "solid-js"
import {
  createModelRevalidation,
  parseModelReference,
  pickDeploymentDefault,
  sameModel,
  type ModelKey,
  type ModelRef,
  type ModelReplacement,
  type OfferedProvider,
} from "./model-availability"

const opus: ModelRef = { providerId: "gateway", modelId: "opus", name: "Opus" }
const sonnet: ModelRef = { providerId: "gateway", modelId: "sonnet", name: "Sonnet" }
const haiku: ModelRef = { providerId: "gateway", modelId: "haiku", name: "Haiku" }

const keyOf = (model: ModelKey) => `${model.providerId}/${model.modelId}`

function harness(initial: { offered: ModelRef[]; selected: ModelRef | undefined; settled?: boolean }) {
  const [offered, setOffered] = createSignal(initial.offered)
  const [selected, setSelected] = createSignal<ModelRef | undefined>(initial.selected)
  const [settled, setSettled] = createSignal(initial.settled ?? true)
  const [scope, setScope] = createSignal("/a")
  const events: ModelReplacement[] = []
  const isOffered = (key: ModelKey) => offered().some((model) => keyOf(model) === keyOf(key))
  const current = () => {
    const pick = selected()
    if (pick && isOffered(pick)) return pick
    return offered()[0]
  }
  createModelRevalidation({
    scope,
    settled,
    current,
    isOffered,
    replacement: () => offered()[0],
    onReplaced: (event) => {
      events.push(event)
      setSelected(event.replacement)
    },
  })
  return { setOffered, setSelected, setSettled, setScope, events, current }
}

function withHarness(initial: Parameters<typeof harness>[0], body: (h: ReturnType<typeof harness>) => void) {
  const { h, dispose } = createRoot((dispose) => ({ h: harness(initial), dispose }))
  try {
    body(h)
  } finally {
    dispose()
  }
}

describe("sameModel", () => {
  test("compares provider and model ids", () => {
    expect(sameModel(opus, { providerId: "gateway", modelId: "opus" })).toBe(true)
    expect(sameModel(opus, sonnet)).toBe(false)
    expect(sameModel(opus, { providerId: "other", modelId: "opus" })).toBe(false)
    expect(sameModel(undefined, opus)).toBe(false)
  })
})

describe("parseModelReference", () => {
  test("splits at the first slash so model ids may contain slashes", () => {
    expect(parseModelReference("openrouter/anthropic/claude")).toEqual({
      providerId: "openrouter",
      modelId: "anthropic/claude",
    })
  })

  test("rejects missing or malformed references", () => {
    expect(parseModelReference(undefined)).toBeUndefined()
    expect(parseModelReference("")).toBeUndefined()
    expect(parseModelReference("noslash")).toBeUndefined()
    expect(parseModelReference("/model")).toBeUndefined()
    expect(parseModelReference("provider/")).toBeUndefined()
  })
})

describe("pickDeploymentDefault", () => {
  const providers: OfferedProvider[] = [
    { id: "alpha", models: [{ id: "a1" }, { id: "a2" }] },
    { id: "beta", models: [{ id: "b1" }] },
  ]
  const withAlphaDefault = (modelId: string) =>
    providers.map((provider) => (provider.id === "alpha" ? { ...provider, defaultModelId: modelId } : provider))
  const offered = new Set(["alpha/a1", "alpha/a2", "beta/b1"])
  const isOffered = (key: ModelKey) => offered.has(keyOf(key))

  test("prefers the deployment configured model when offered", () => {
    expect(pickDeploymentDefault({ configured: "beta/b1", providers, isOffered })).toEqual({
      providerId: "beta",
      modelId: "b1",
    })
  })

  test("falls back to the provider default when the configured model is not offered", () => {
    expect(pickDeploymentDefault({ configured: "beta/gone", providers: withAlphaDefault("a2"), isOffered })).toEqual({
      providerId: "alpha",
      modelId: "a2",
    })
  })

  test("falls back to the first offered model", () => {
    expect(pickDeploymentDefault({ configured: undefined, providers: withAlphaDefault("gone"), isOffered })).toEqual({
      providerId: "alpha",
      modelId: "a1",
    })
  })

  test("returns undefined when nothing is offered", () => {
    expect(pickDeploymentDefault({ configured: "beta/b1", providers, isOffered: () => false })).toBeUndefined()
  })
})

describe("createModelRevalidation", () => {
  test("keeps the selection when the reloaded list still offers it", () => {
    withHarness({ offered: [opus, sonnet], selected: sonnet }, (h) => {
      h.setOffered([haiku, sonnet])
      expect(h.events).toEqual([])
      expect(h.current()).toEqual(sonnet)
    })
  })

  test("replaces a removed selection with the deployment default and reports it once", () => {
    withHarness({ offered: [opus, sonnet], selected: sonnet }, (h) => {
      h.setOffered([haiku, opus])
      expect(h.events).toEqual([{ removed: sonnet, replacement: haiku }])
      expect(h.current()).toEqual(haiku)
      h.setOffered([haiku, opus])
      expect(h.events).toHaveLength(1)
    })
  })

  test("reports a removal with no replacement when nothing offered resolves", () => {
    withHarness({ offered: [sonnet], selected: sonnet }, (h) => {
      h.setOffered([])
      expect(h.events).toEqual([{ removed: sonnet, replacement: undefined }])
    })
  })

  test("waits until the list has settled before revalidating", () => {
    withHarness({ offered: [opus, sonnet], selected: sonnet }, (h) => {
      h.setSettled(false)
      h.setOffered([])
      expect(h.events).toEqual([])
      h.setOffered([opus])
      h.setSettled(true)
      expect(h.events).toEqual([{ removed: sonnet, replacement: opus }])
    })
  })

  test("does not report a user switching between offered models", () => {
    withHarness({ offered: [opus, sonnet], selected: sonnet }, (h) => {
      h.setSelected(opus)
      h.setOffered([opus])
      expect(h.events).toEqual([])
    })
  })

  test("resets the baseline when the directory changes instead of comparing across directories", () => {
    withHarness({ offered: [opus, sonnet], selected: sonnet }, (h) => {
      h.setSettled(false)
      h.setScope("/b")
      h.setOffered([haiku])
      h.setSettled(true)
      expect(h.events).toEqual([])
      expect(h.current()).toEqual(haiku)
      h.setOffered([opus])
      expect(h.events).toEqual([{ removed: haiku, replacement: opus }])
    })
  })

  test("resets the baseline on a directory change to an already settled list", () => {
    withHarness({ offered: [opus, sonnet], selected: sonnet }, (h) => {
      batch(() => {
        h.setScope("/b")
        h.setOffered([haiku])
      })
      expect(h.events).toEqual([])
      expect(h.current()).toEqual(haiku)
    })
  })
})
