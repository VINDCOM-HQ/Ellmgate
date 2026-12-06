import { ApiError } from "#lib/server/api-utils.ts"
import { loadWebCategoryBundle } from "./web-category-bundle"

export const WEB_CATEGORY_PACK_CACHE_CONTROL = "no-store"

const PACK_SHA256 = /^[0-9a-f]{64}$/

export type PackBytesLookup = (sha256: string) => Promise<Uint8Array | null>

export function parsePackSha256(raw: string | undefined): string {
  const value = raw ?? ""
  if (!PACK_SHA256.test(value)) throw new ApiError(404, "Not found")
  return value
}

export async function bundledPackBytes(sha256: string): Promise<Uint8Array | null> {
  const { bundled } = await loadWebCategoryBundle()
  return bundled.manifest.sha256 === sha256 ? bundled.bytes : null
}

export async function findPackBytes(sha256: string, lookups: readonly PackBytesLookup[]): Promise<Uint8Array | null> {
  for (const lookup of lookups) {
    const bytes = await lookup(sha256)
    if (bytes !== null) return bytes
  }
  return null
}

export function packResponse(bytes: Uint8Array): Response {
  const body = new Uint8Array(bytes)
  return new Response(body, {
    status: 200,
    headers: {
      "Cache-Control": WEB_CATEGORY_PACK_CACHE_CONTROL,
      "X-Content-Type-Options": "nosniff",
      "Content-Type": "application/octet-stream",
      "Content-Length": String(body.byteLength),
    },
  })
}

export async function servePack(rawSha256: string | undefined, lookups: readonly PackBytesLookup[]): Promise<Response> {
  const sha256 = parsePackSha256(rawSha256)
  const bytes = await findPackBytes(sha256, lookups)
  if (bytes === null) throw new ApiError(404, "Not found")
  return packResponse(bytes)
}
