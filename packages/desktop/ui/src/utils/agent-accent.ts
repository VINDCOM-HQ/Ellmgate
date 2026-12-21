import { agentHexColor } from "@ellmgate-ai/ui/display/agent-dot"

const BUILT_IN_AGENT_ROLES = new Map([
  ["ask", "var(--agent-ask)"],
  ["build", "var(--agent-build)"],
  ["docs", "var(--agent-docs)"],
  ["plan", "var(--agent-plan)"],
])

export function agentRoleAccent(name: string) {
  return BUILT_IN_AGENT_ROLES.get(name) ?? BUILT_IN_AGENT_ROLES.get(name.toLowerCase())
}

export function agentAccent(name: string, custom?: string | null) {
  return agentHexColor(custom) ?? agentRoleAccent(name)
}
