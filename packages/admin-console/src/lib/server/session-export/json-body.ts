import { ApiError } from "#lib/server/api-utils.ts"
import { readCappedBody } from "./ingest"
import { validationError } from "@vindcom/platform-core/http/api-error"

const MAX_JSON_BODY_BYTES = 64 * 1024

export async function readJsonBody(request: Request): Promise<unknown> {
  const contentType = (request.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase()
  if (contentType !== "application/json") throw new ApiError(415, "Content-Type must be application/json")
  const text = await readCappedBody(request, MAX_JSON_BODY_BYTES)
  try {
    return JSON.parse(text)
  } catch {
    throw validationError("", "The request body is not valid JSON")
  }
}
