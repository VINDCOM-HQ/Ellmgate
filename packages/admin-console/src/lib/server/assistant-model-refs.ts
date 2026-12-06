type ModelRef = { providerId: string; modelId: string }

type PersonaModelRefSource = {
  modelStrategy: string
  model: ModelRef | null
  routingRules: ReadonlyArray<{ model: ModelRef; label?: string }>
}

const keyOf = (ref: ModelRef): string => `${ref.providerId}/${ref.modelId}`

export function collectPersonaModelRefs(persona: PersonaModelRefSource): ModelRef[] {
  const refs =
    persona.modelStrategy === "fixed"
      ? persona.model
        ? [persona.model]
        : []
      : persona.modelStrategy === "routed"
        ? [...persona.routingRules.map((rule) => rule.model), ...(persona.model ? [persona.model] : [])]
        : []
  return refs.filter((ref, index) => refs.findIndex((other) => keyOf(other) === keyOf(ref)) === index)
}
