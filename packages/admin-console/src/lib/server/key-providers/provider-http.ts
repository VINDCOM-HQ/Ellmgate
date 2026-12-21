import { requireHttpTransport } from "@vindcom/platform-core/http/transport-policy"
import type { z } from "zod"
import { readCappedText } from "@vindcom/platform-core/http/capped-body"
import { consoleUserAgent } from "../console-user-agent"

export const KEY_PROVIDER_TIMEOUT_MS = 5000
export const MAX_KEY_PROVIDER_REPLY_BYTES = 65_536

export function keyProviderHeaders(headers: Readonly<Record<string, string>>): Record<string, string> {
  return { accept: "application/json", ...headers, "user-agent": consoleUserAgent("Admin-Console") }
}

function parsedJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

export async function readKeyProviderReply<T>(response: Response, schema: z.ZodType<T>, provider: string): Promise<T> {
  const text = await readCappedText(response, MAX_KEY_PROVIDER_REPLY_BYTES)
  if (text === null) throw new Error(`${provider} returned a reply larger than ${MAX_KEY_PROVIDER_REPLY_BYTES} bytes`)
  const parsed = schema.safeParse(parsedJson(text))
  if (!parsed.success) throw new Error(`${provider} returned an unreadable reply`)
  return parsed.data
}

export function fetchKeyProvider(client: typeof fetch, url: string, init: RequestInit): Promise<Response> {
  requireHttpTransport(url)
  return client(url, { ...init, redirect: "error" })
}
