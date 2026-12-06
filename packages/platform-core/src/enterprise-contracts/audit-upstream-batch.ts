export const AGENT_AUDIT_AGENT_TYPES = ["tui", "desktop", "vscode"] as const

export type AgentAuditAgentType = (typeof AGENT_AUDIT_AGENT_TYPES)[number]

export interface AgentAuditEventEnvelope {
  eventId: number
  timestamp: string
  category: string
  action: string
  machine: unknown
  details: unknown
}

export interface AgentAuditBatchEntry {
  sequence: number
  event: AgentAuditEventEnvelope
}

export interface AgentAuditBatchPayload {
  deviceId: string
  agentType: AgentAuditAgentType
  events: AgentAuditBatchEntry[]
}
