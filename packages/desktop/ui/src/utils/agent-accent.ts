const BUILT_IN_AGENT_ROLES = new Map([
  ["ask", "var(--agent-ask)"],
  ["build", "var(--agent-build)"],
  ["docs", "var(--agent-docs)"],
  ["plan", "var(--agent-plan)"],
])

export function agentAccent(name: string, custom?: string) {
  return custom || BUILT_IN_AGENT_ROLES.get(name) || BUILT_IN_AGENT_ROLES.get(name.toLowerCase())
}
