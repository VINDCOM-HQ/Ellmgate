import { createMemo } from "solid-js"
import { createStore } from "solid-js/store"
import { defineScopedContext } from "@ellmgate-ai/ui/providers/scoped-context"
import { useProviderCatalog } from "@/hooks/provider-catalog"
import { StoreScope, createStoredState } from "@/utils/stored-state"
import {
  modelId,
  newestPerFamily,
  presentName,
  resolveVisibility,
  withRecent,
  type ModelKey,
  type Visibility,
} from "./catalog"

export type { ModelKey } from "./catalog"

type UserPreference = ModelKey & { visibility: Visibility; favorite?: boolean }

type ModelPrefs = {
  user: UserPreference[]
  recent: ModelKey[]
  variant?: Record<string, string | undefined>
}

const variantId = (key: ModelKey) => `${key.providerId}/${key.modelId}`

function createModelCatalog() {
  const providers = useProviderCatalog()
  const [prefs, setPrefs, , ready] = createStoredState(
    StoreScope.app("model"),
    createStore<ModelPrefs>({ user: [], recent: [], variant: {} }),
  )

  const connected = createMemo(() => new Set(providers.all().map((provider) => provider.id)))

  const catalog = createMemo(() =>
    providers.all().flatMap((provider) => provider.models.map((model) => ({ ...model, provider }))),
  )

  const latest = createMemo(() => new Set(newestPerFamily(catalog()).map(modelId)))

  const choices = createMemo(() => new Map(prefs.user.map((entry) => [modelId(entry), entry.visibility] as const)))

  const list = createMemo(() => catalog().map((model) => ({ ...model, ...presentName(model.name) })))

  const find = (key: ModelKey) =>
    list().find((model) => model.id === key.modelId && model.provider.id === key.providerId)

  const visible = (key: ModelKey) =>
    resolveVisibility({
      explicit: choices().get(modelId(key)),
      latest: latest().has(modelId(key)),
      releaseDate: find(key)?.releaseDate,
    })

  const setVisibility = (key: ModelKey, shown: boolean) => {
    const visibility: Visibility = shown ? "show" : "hide"
    const index = prefs.user.findIndex((entry) => entry.providerId === key.providerId && entry.modelId === key.modelId)
    if (index >= 0) setPrefs("user", index, { visibility })
    else setPrefs("user", [...prefs.user, { ...key, visibility }])
  }

  const setVariant = (key: ModelKey, value: string | undefined) => {
    if (!prefs.variant) setPrefs("variant", { [variantId(key)]: value })
    else setPrefs("variant", variantId(key), value)
  }

  return {
    ready,
    list,
    find,
    visible,
    setVisibility,
    needsAuth: (providerId: string) => !connected().has(providerId),
    recent: {
      list: createMemo(() => prefs.recent),
      push: (key: ModelKey) => setPrefs("recent", withRecent(prefs.recent, key)),
    },
    variant: {
      get: (key: ModelKey) => prefs.variant?.[variantId(key)],
      set: setVariant,
    },
  }
}

export const { use: useModelCatalog, Provider: ModelCatalogProvider } = defineScopedContext({
  label: "ModelCatalog",
  build: createModelCatalog,
})
