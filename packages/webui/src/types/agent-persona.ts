export interface ChatAgentOption {
  name: string
  description?: string
  permission?: Record<string, unknown>
  color?: string | null
}
