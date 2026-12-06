import { CommunityClient } from "@vindcom/platform-core/auth/community-clients"
import { DeviceHeartbeat } from "@vindcom/platform-core/device-api/heartbeat"

export function resolveHeartbeatAgentType(input: {
  clientId?: string
  claimed: DeviceHeartbeat.AgentType
}): DeviceHeartbeat.AgentType {
  if (!input.clientId || !CommunityClient.isValid(input.clientId)) return input.claimed
  return DeviceHeartbeat.AgentType.parse(CommunityClient.agentType(input.clientId))
}
