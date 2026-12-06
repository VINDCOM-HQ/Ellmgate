export const COMPOSER_STYLE_OPTIONS = [
  { value: "normal", label: "Normal" },
  { value: "learning", label: "Learning" },
  { value: "concise", label: "Concise" },
  { value: "explanatory", label: "Explanatory" },
  { value: "formal", label: "Formal" },
] as const

export type ComposerStyleValue = (typeof COMPOSER_STYLE_OPTIONS)[number]["value"]

const STYLE_SYSTEM: Record<Exclude<ComposerStyleValue, "normal">, string> = {
  learning:
    "Teaching mode: explain step by step, define terms briefly, and use short examples. Ask a clarifying question when the goal is ambiguous.",
  concise: "Be concise: short sentences, minimal preamble, bullet points when they help scanning.",
  explanatory: "Be thorough: structured explanations, explicit reasoning, and clear headings when the answer is long.",
  formal: "Use a formal, professional tone suitable for workplace communication.",
}

export function systemPromptForComposerStyle(style: ComposerStyleValue): string | undefined {
  if (style === "normal") return undefined
  return STYLE_SYSTEM[style]
}

export type ManagedSkillListItem = {
  name: string
  description?: string
}

export function managedSkillsFromBootstrapConfig(config: Record<string, unknown> | undefined): ManagedSkillListItem[] {
  if (!config) return []
  const raw = config.managedSkills
  if (!Array.isArray(raw)) return []
  const out: ManagedSkillListItem[] = []
  for (const row of raw) {
    if (!row || typeof row !== "object") continue
    const name = (row as { name?: unknown }).name
    if (typeof name !== "string" || name.trim().length === 0) continue
    const description = (row as { description?: unknown }).description
    out.push({
      name: name.trim(),
      ...(typeof description === "string" && description.trim().length > 0 ? { description: description.trim() } : {}),
    })
  }
  return out.sort((a, b) => a.name.localeCompare(b.name))
}

export type WebSearchPolicyView = {
  enabled: boolean
}

export function webSearchPolicyFromBootstrapConfig(
  config: Record<string, unknown> | undefined,
): WebSearchPolicyView | undefined {
  if (!config) return undefined
  const ws = config.webSearch
  if (!ws || typeof ws !== "object") return undefined
  const enabled = (ws as { enabled?: unknown }).enabled
  if (typeof enabled !== "boolean") return undefined
  return { enabled }
}

export function composerWebSearchToolActive(input: {
  enabled: boolean
  policy: WebSearchPolicyView | undefined
}): boolean {
  if (!input.enabled) return false
  if (input.policy !== undefined && !input.policy.enabled) return false
  return true
}
