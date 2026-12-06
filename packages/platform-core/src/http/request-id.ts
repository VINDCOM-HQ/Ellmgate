export { REQUEST_ID_HEADER, isUuidV7, uuidV7 } from "@ellmgate-ai/sdk/request-id"

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export function isRequestId(value: string): boolean {
  return UUID_PATTERN.test(value)
}
