import { StrictJson } from "@vindcom/platform-core/enrollment/strict-json"

export type BoundedJson = { readonly ok: true; readonly value: unknown } | { readonly ok: false }

export async function readBoundedBytes(request: Request, maxBytes: number): Promise<Uint8Array | null> {
  const declared = Number(request.headers.get("content-length") ?? "0")
  if (Number.isFinite(declared) && declared > maxBytes) return null
  const bytes = new Uint8Array(await request.arrayBuffer())
  return bytes.byteLength > maxBytes ? null : bytes
}

async function boundedText(request: Request, maxBytes: number): Promise<string | null> {
  const bytes = await readBoundedBytes(request, maxBytes)
  return bytes === null ? null : new TextDecoder("utf-8", { fatal: false }).decode(bytes)
}

export async function readBoundedJson(request: Request, maxBytes: number): Promise<BoundedJson> {
  const text = await boundedText(request, maxBytes)
  if (text === null) return { ok: false }
  if (text.trim() === "") return { ok: true, value: {} }
  try {
    return { ok: true, value: JSON.parse(text) as unknown }
  } catch {
    return { ok: false }
  }
}

export async function readStrictJson(request: Request, maxBytes: number): Promise<BoundedJson> {
  const text = await boundedText(request, maxBytes)
  if (text === null) return { ok: false }
  const parsed = StrictJson.parse(text, maxBytes)
  return parsed.ok ? { ok: true, value: parsed.value } : { ok: false }
}

export function readBoundedText(request: Request, maxBytes: number): Promise<string | null> {
  return boundedText(request, maxBytes)
}
