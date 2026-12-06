import { HouseClient } from "@vindcom/platform-core/http/client-header"
import { REQUEST_ID_HEADER, uuidV7 } from "@vindcom/platform-core/http/request-id"

export function gatewayIdentityHeaders(): Record<string, string> {
  return {
    [HouseClient.HEADER]: HouseClient.current("webui"),
    [REQUEST_ID_HEADER]: uuidV7(),
  }
}
