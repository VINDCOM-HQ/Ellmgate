import { getLogContext } from "@ellmgate-ai/util/structured-logger"
import { HouseClient } from "@vindcom/platform-core/http/client-header"
import { REQUEST_ID_HEADER, uuidV7 } from "@vindcom/platform-core/http/request-id"

export function currentRequestId(): string | undefined {
  return getLogContext().requestId
}

export function houseHeaders(): Record<string, string> {
  return {
    [HouseClient.HEADER]: HouseClient.current(HouseClient.ADMIN_CONSOLE),
    [REQUEST_ID_HEADER]: currentRequestId() ?? uuidV7(),
  }
}
