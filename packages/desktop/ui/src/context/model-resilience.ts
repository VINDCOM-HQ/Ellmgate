import { createMemo, type Accessor } from "solid-js"
import { createEventBus } from "@solid-primitives/event-bus"
import {
  createModelRevalidation,
  pickDeploymentDefault,
  type ModelKey,
  type ModelRef,
  type ModelReplacement,
  type OfferedProvider,
} from "./model-availability"
import { createSendGate } from "./send-gate"

export function createModelResilience(input: {
  directory: Accessor<string>
  loaded: Accessor<boolean>
  reload: () => void
  providers: Accessor<readonly OfferedProvider[]>
  configured: Accessor<string | undefined>
  isOffered: (key: ModelKey) => boolean
  find: (key: ModelKey) => ModelRef | undefined
  current: Accessor<ModelRef | undefined>
  select: (key: ModelKey | undefined) => void
}) {
  const gate = createSendGate({ directory: input.directory, loaded: input.loaded, reload: input.reload })
  const replaced = createEventBus<ModelReplacement>()

  const resolve = (key: ModelKey) => (input.isOffered(key) ? input.find(key) : undefined)

  const deploymentDefault = createMemo(() => {
    const key = pickDeploymentDefault({
      configured: input.configured(),
      providers: input.providers(),
      isOffered: input.isOffered,
    })
    return key ? input.find(key) : undefined
  })

  createModelRevalidation({
    scope: input.directory,
    settled: () => input.loaded() && !gate.blocked() && input.providers().length > 0,
    current: input.current,
    isOffered: input.isOffered,
    replacement: deploymentDefault,
    onReplaced: (event) => {
      const next = event.replacement
      input.select(next ? { providerId: next.providerId, modelId: next.modelId } : undefined)
      replaced.emit(event)
    },
  })

  return {
    resolve,
    sendBlock: gate.blocked,
    markConfigPending: gate.markPending,
    replaced: { listen: replaced.listen },
  }
}
