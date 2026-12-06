import { CommunityClient } from "@vindcom/platform-core/auth/community-clients"
import { WebuiBootstrap } from "@vindcom/platform-core/config/managed-config-webui"
import { HouseClient } from "@vindcom/platform-core/http/client-header"

export type BootstrapAudience = "agent" | "webui"

const COMMUNITY_WEBUI_CLIENT_ID: CommunityClient.Id = "ellmgate-webui"

export type BootstrapAudienceInput = {
  readonly clientId: string | undefined
  readonly clientLabel: string | null
  readonly enterpriseWebuiClientId: string | null
}

function isWebuiClientId(clientId: string | undefined, enterpriseWebuiClientId: string | null): boolean {
  if (!clientId) return false
  return clientId === COMMUNITY_WEBUI_CLIENT_ID || (enterpriseWebuiClientId !== null && clientId === enterpriseWebuiClientId)
}

export function bootstrapAudienceOf(input: BootstrapAudienceInput): BootstrapAudience {
  if (isWebuiClientId(input.clientId, input.enterpriseWebuiClientId)) return "webui"
  if (WebuiBootstrap.isWebuiClientLabel(input.clientLabel)) return "webui"
  return "agent"
}

export function bootstrapAudienceOfRequest(
  request: Request,
  clientId: string | undefined,
  enterpriseWebuiClientId: string | null,
): BootstrapAudience {
  return bootstrapAudienceOf({
    clientId,
    clientLabel: request.headers.get(HouseClient.HEADER),
    enterpriseWebuiClientId,
  })
}
