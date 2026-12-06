import type { z } from "zod"
import { ApiError, parseInput } from "./api-utils"
import { validationError } from "@vindcom/platform-core/http/api-error"

function tooLarge(): ApiError {
  return new ApiError(413, "Telemetry batch too large", "payload_too_large")
}

export async function readBoundedBytes(request: Request, maxBytes: number): Promise<Uint8Array<ArrayBuffer>> {
  const declared = Number(request.headers.get("content-length") ?? "0")
  if (Number.isFinite(declared) && declared > maxBytes) throw tooLarge()
  const reader = request.body?.getReader()
  if (!reader) throw validationError("", "The request body is not valid JSON")
  let size = 0
  const chunks: Uint8Array[] = []
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > maxBytes) {
        await reader.cancel()
        throw tooLarge()
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const bytes = new Uint8Array(size)
  chunks.reduce((offset, chunk) => {
    bytes.set(chunk, offset)
    return offset + chunk.byteLength
  }, 0)
  return bytes
}

export function parseBoundedJson<T>(bytes: Uint8Array, schema: z.ZodType<T>): T {
  let raw: unknown
  try {
    raw = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes))
  } catch {
    throw validationError("", "The request body is not valid JSON")
  }
  return parseInput(schema, raw)
}

export async function readBoundedJson<T>(request: Request, schema: z.ZodType<T>, maxBytes: number): Promise<T> {
  return parseBoundedJson(await readBoundedBytes(request, maxBytes), schema)
}
