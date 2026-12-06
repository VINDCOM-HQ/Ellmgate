import { createEffect, createMemo, untrack, type Accessor } from "solid-js"

export type ModelKey = { providerId: string; modelId: string }
export type ModelRef = ModelKey & { name: string }
export type ModelReplacement = { removed: ModelRef; replacement: ModelRef | undefined }

export type OfferedProvider = { id: string; models: readonly { id: string }[]; defaultModelId?: string }

export function sameModel(a: ModelKey | undefined, b: ModelKey | undefined): boolean {
  if (!a || !b) return false
  return a.providerId === b.providerId && a.modelId === b.modelId
}

export function parseModelReference(reference: string | undefined): ModelKey | undefined {
  if (!reference) return undefined
  const slash = reference.indexOf("/")
  if (slash <= 0 || slash === reference.length - 1) return undefined
  return { providerId: reference.slice(0, slash), modelId: reference.slice(slash + 1) }
}

export function pickDeploymentDefault(input: {
  configured: string | undefined
  providers: readonly OfferedProvider[]
  isOffered: (key: ModelKey) => boolean
}): ModelKey | undefined {
  const configured = parseModelReference(input.configured)
  if (configured && input.isOffered(configured)) return configured
  const candidates = input.providers.flatMap((provider) => {
    const first = provider.models[0]?.id
    return [provider.defaultModelId, first]
      .filter((modelId): modelId is string => !!modelId)
      .map((modelId) => ({ providerId: provider.id, modelId }))
  })
  return candidates.find((candidate) => input.isOffered(candidate))
}

type Revalidation = { scope: string; baseline: ModelRef | undefined; event: ModelReplacement | undefined }

export function createModelRevalidation(input: {
  scope: Accessor<string>
  settled: Accessor<boolean>
  current: Accessor<ModelRef | undefined>
  isOffered: (key: ModelKey) => boolean
  replacement: Accessor<ModelRef | undefined>
  onReplaced: (event: ModelReplacement) => void
}) {
  const settledCurrent = () => (input.settled() ? input.current() : undefined)
  const revalidation = createMemo<Revalidation>(
    (previous) => {
      const scope = input.scope()
      if (scope !== previous.scope) return { scope, baseline: settledCurrent(), event: undefined }
      if (!input.settled()) return { scope, baseline: previous.baseline, event: undefined }
      const prior = previous.baseline
      if (prior && !input.isOffered(prior)) {
        const replacement = input.replacement()
        return { scope, baseline: replacement, event: { removed: prior, replacement } }
      }
      return { scope, baseline: input.current(), event: undefined }
    },
    { scope: untrack(input.scope), baseline: untrack(settledCurrent), event: undefined },
  )
  createEffect(() => {
    const event = revalidation().event
    if (event) untrack(() => input.onReplaced(event))
  })
}
