import type { ChatAgentOption } from "@/types/agent-persona"

const PLACEHOLDER_BY_PERSONA_KEY: Record<string, string> = {
  build: "Describe what to build or run. Tools follow your permissions.",
  "code-review": "Paste code, a diff, or a file path to review.",
  documentation: "Ask for docs, explanations, or README-style help.",
  explore: "Explore a topic or repo with open-ended questions.",
  general: "Ask anything.",
  orchestrator: "Describe a multi-step goal to coordinate.",
  plan: "Share a goal and constraints to plan against.",
  "security-review": "Share code, config, or a flow for a security review.",
  "test-writer": "Describe behavior or paste code to add or refine tests.",
}

function normalizePersonaKey(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, "-")
}

function truncateForPlaceholder(text: string, max: number): string {
  const t = text.trim().replace(/\s+/g, " ")
  if (t.length <= max) return t
  return `${t.slice(0, max - 1).trimEnd()}…`
}

export function composerPlaceholderForChat(
  healthOk: boolean,
  selectedName: string | null,
  agents: ChatAgentOption[] | undefined,
): string {
  if (!healthOk) return "Connect to Ellmgate to chat…"
  if (!selectedName || !agents?.length) return "Message…"

  const agent = agents.find((a) => a.name === selectedName)
  if (!agent) return "Message…"

  const key = normalizePersonaKey(agent.name)
  const curated = PLACEHOLDER_BY_PERSONA_KEY[key]
  if (curated) return curated

  if (agent.description?.trim()) {
    return truncateForPlaceholder(agent.description, 100)
  }

  return `Message ${agent.name}…`
}
