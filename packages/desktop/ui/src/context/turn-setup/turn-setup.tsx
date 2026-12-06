import { createStore } from "solid-js/store"
import { batch, createMemo } from "solid-js"
import { defineScopedContext } from "@ellmgate-ai/ui/providers/scoped-context"
import { toBase64Url } from "@ellmgate-ai/util/base64url"
import { useProviderCatalog } from "@/hooks/provider-catalog"
import { useModelCatalog } from "@/context/models/model-catalog"
import { useDirectoryClient } from "../engine/directory-client"
import { useConversations } from "../conversation/conversation-store"
import { useWorkspaceStore } from "../workspace/workspace-store"
import { configuredModelReference } from "../workspace/store/settings"
import { parseModelReference, type ModelKey, type ModelRef } from "../model-availability"
import { createModelResilience } from "../model-resilience"
import {
  defaultAgentOf,
  effortVariants,
  firstOffered,
  nextVariant,
  providerCandidates,
  requestedAgentName,
  stepThrough,
} from "./selection"

export type { ModelKey }

function createTurnSetup() {
  const dirClient = useDirectoryClient()
  const chats = useConversations()
  const providers = useProviderCatalog()
  const connectedIds = createMemo(() => new Set(providers.all().map((provider) => provider.id)))
  const models = useModelCatalog()
  const workspaceStore = useWorkspaceStore()

  const isOffered = (key: ModelKey) =>
    !!providers
      .all()
      .find((provider) => provider.id === key.providerId)
      ?.models.some((model) => model.id === key.modelId) && connectedIds().has(key.providerId)

  const agents = createMemo(() => chats.data.agent.filter((entry) => entry.mode !== "subagent" && !entry.hidden))
  const [selection, setSelection] = createStore<{ agent?: string; model: Record<string, ModelKey | undefined> }>({
    agent: undefined,
    model: {},
  })

  const currentAgent = () => {
    const list = agents()
    return list.find((entry) => entry.name === selection.agent) ?? defaultAgentOf(list)
  }

  const requestedAgent = () => requestedAgentName(agents(), selection.agent)

  const chooseAgent = (name: string | undefined) => setSelection("agent", requestedAgentName(agents(), name))

  const fallbackModel = createMemo<ModelKey | undefined>(() =>
    firstOffered(
      [
        parseModelReference(configuredModelReference(chats.data.config)),
        ...models.recent.list(),
        ...providerCandidates(providers.all()),
      ],
      isOffered,
    ),
  )

  const activeModel = createMemo(() => {
    const active = currentAgent()
    if (!active) return undefined
    const key = firstOffered([selection.model[active.name], active.model, fallbackModel()], isOffered)
    return key ? models.find(key) : undefined
  })

  const keyOf = (entry: { id: string; provider: { id: string } }): ModelKey => ({
    providerId: entry.provider.id,
    modelId: entry.id,
  })

  const recentModels = createMemo(() => models.recent.list().flatMap((key) => models.find(key) ?? []))

  const pinModel = (key: ModelKey | undefined) => {
    const active = currentAgent()
    if (active) setSelection("model", active.name, key)
  }

  const setModel = (key: ModelKey | undefined, options?: { recent?: boolean }) =>
    batch(() => {
      pinModel(key ?? fallbackModel())
      if (key) models.setVisibility(key, true)
      if (key && options?.recent) models.recent.push(key)
    })

  const toRef = (key: ModelKey): ModelRef | undefined => {
    const found = models.find(key)
    return found ? { ...keyOf(found), name: found.name } : undefined
  }

  const resilience = createModelResilience({
    directory: () => dirClient.directory,
    loaded: () => chats.ready,
    reload: () => workspaceStore.refresh(dirClient.directory),
    providers: providers.all,
    configured: () => configuredModelReference(chats.data.config),
    isOffered,
    find: toRef,
    current: () => {
      const active = activeModel()
      return active ? toRef(keyOf(active)) : undefined
    },
    select: pinModel,
  })

  const stepAgent = (direction: 1 | -1) => {
    const list = agents()
    const index = list.findIndex((entry) => entry.name === currentAgent()?.name)
    const target = stepThrough(list, index, direction)
    if (list.length === 0) setSelection("agent", undefined)
    if (!target) return
    chooseAgent(target.name)
    if (target.model) setModel({ providerId: target.model.providerId, modelId: target.model.modelId })
  }

  const agent = {
    list: agents,
    current: currentAgent,
    requested: requestedAgent,
    set: chooseAgent,
    move: stepAgent,
  }

  const stepModel = (direction: 1 | -1) => {
    const active = activeModel()
    const list = recentModels()
    const index = active
      ? list.findIndex((entry) => entry.provider.id === active.provider.id && entry.id === active.id)
      : -1
    const target = index < 0 ? undefined : stepThrough(list, index, direction)
    if (target) setModel(keyOf(target))
  }

  const variants = () => {
    const active = activeModel()
    return effortVariants(active?.variants ?? [], chats.data.config?.effortPolicy ?? undefined)
  }

  const currentVariant = () => {
    const active = activeModel()
    return active ? models.variant.get(keyOf(active)) : undefined
  }

  const setVariant = (value: string | undefined) => {
    const active = activeModel()
    if (active) models.variant.set(keyOf(active), value)
  }

  const model = {
    ready: models.ready,
    current: activeModel,
    recent: recentModels,
    list: models.list,
    cycle: stepModel,
    resolve: resilience.resolve,
    replaced: resilience.replaced,
    sendBlock: resilience.sendBlock,
    markConfigPending: resilience.markConfigPending,
    set: setModel,
    visible: (key: ModelKey) => models.visible(key),
    setVisibility: (key: ModelKey, visible: boolean) => models.setVisibility(key, visible),
    variant: {
      current: currentVariant,
      list: variants,
      set: setVariant,
      cycle() {
        const step = nextVariant(variants(), currentVariant())
        if (step.change) setVariant(step.value)
      },
    },
  }

  const slug = createMemo(() => toBase64Url(dirClient.directory))

  return { slug, model, agent }
}

export const { use: useTurnSetup, Provider: TurnSetupProvider } = defineScopedContext({
  label: "TurnSetup",
  build: createTurnSetup,
})
