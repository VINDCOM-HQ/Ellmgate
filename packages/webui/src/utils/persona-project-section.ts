import type { ChatAgentOption } from "@/types/agent-persona"

export type PersonaProjectSectionLabels = {
  title: string
  newItemLabel: string
  emptyHint: string
}

function normalizePersonaKey(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, "-")
}

const BY_PERSONA: Record<string, PersonaProjectSectionLabels> = {
  build: {
    title: "Builds",
    newItemLabel: "New build",
    emptyHint: "Track features and experiments you’re building.",
  },
  "code-review": {
    title: "Reviews",
    newItemLabel: "New review",
    emptyHint: "Track PRs, diffs, and snippets you’re reviewing.",
  },
  documentation: {
    title: "Doc sets",
    newItemLabel: "New doc set",
    emptyHint: "Group docs and explainers you’re working on.",
  },
  explore: {
    title: "Explorations",
    newItemLabel: "New exploration",
    emptyHint: "Save threads and ideas you’re exploring.",
  },
  general: {
    title: "Projects",
    newItemLabel: "New project",
    emptyHint: "Organize work for this persona.",
  },
  orchestrator: {
    title: "Plans",
    newItemLabel: "New plan",
    emptyHint: "Track multi-step flows you’re coordinating.",
  },
  plan: {
    title: "Plans",
    newItemLabel: "New plan",
    emptyHint: "Capture goals, constraints, and next steps.",
  },
  "security-review": {
    title: "Security reviews",
    newItemLabel: "New review",
    emptyHint: "Track surfaces, threats, and fixes you’re reviewing.",
  },
  "test-writer": {
    title: "Test plans",
    newItemLabel: "New test plan",
    emptyHint: "Track behaviors and cases you’re covering with tests.",
  },
}

const GENERIC: PersonaProjectSectionLabels = {
  title: "Projects",
  newItemLabel: "New project",
  emptyHint: "Pick an agent to tailor this list to your workflow.",
}

export function personaProjectSectionForAgent(
  agentName: string | null,
  agents: ChatAgentOption[] | undefined,
): PersonaProjectSectionLabels {
  if (!agentName || !agents?.length) {
    return GENERIC
  }

  const agent = agents.find((a) => a.name === agentName)
  if (!agent) {
    return {
      title: "Projects",
      newItemLabel: "New project",
      emptyHint: "Organize work for this persona.",
    }
  }

  const key = normalizePersonaKey(agent.name)
  const mapped = BY_PERSONA[key]
  if (mapped) {
    return mapped
  }

  const label = agent.name.trim()
  return {
    title: `${label} projects`,
    newItemLabel: `New ${label}`,
    emptyHint: `Organize work scoped to ${label}.`,
  }
}
