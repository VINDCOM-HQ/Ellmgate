import { requireHttpTransport } from "@vindcom/platform-core/http/transport-policy"
import { OIDC_USER_AGENT } from "./user-agent"
import { UrlValidation } from "@vindcom/platform-core/security/url-validation"
import { DiscoveryDocument } from "./types"
import { OIDC_DISCOVERY_HTTP_ERROR_NAME, OIDC_DISCOVERY_REJECTED_ERROR_NAME } from "../auth/oidc-error-codes"

export namespace OidcDiscovery {
  export const CACHE_TTL_MS = 5 * 60 * 1000
  export const MAX_DOCUMENT_BYTES = 256 * 1024
  const FETCH_TIMEOUT_MS = 10_000
  const WELL_KNOWN_SUFFIX = "/.well-known/openid-configuration"

  export type RejectionReason = "issuer_mismatch" | "templated_issuer" | "document_too_large"

  interface CacheEntry {
    readonly document: Promise<DiscoveryDocument>
    readonly fetchedAt: number
  }

  export class DiscoveryHttpError extends Error {
    readonly status: number
    constructor(status: number) {
      super(`OIDC discovery failed with status ${status}`)
      this.name = OIDC_DISCOVERY_HTTP_ERROR_NAME
      this.status = status
    }
  }

  export class DiscoveryRejectedError extends Error {
    readonly reason: RejectionReason
    constructor(reason: RejectionReason) {
      super(`OIDC discovery document was refused: ${reason}`)
      this.name = OIDC_DISCOVERY_REJECTED_ERROR_NAME
      this.reason = reason
    }
  }

  const cache = new Map<string, CacheEntry>()

  export function documentUrlFor(discoveryUrl: string): string {
    const trimmed = discoveryUrl.replace(/\/+$/, "")
    return trimmed.endsWith(WELL_KNOWN_SUFFIX) ? trimmed : `${trimmed}${WELL_KNOWN_SUFFIX}`
  }

  function expectedIssuerFor(documentUrl: string): string {
    return documentUrl.slice(0, documentUrl.length - WELL_KNOWN_SUFFIX.length)
  }

  async function readCapped(response: Response): Promise<string> {
    const reader = response.body?.getReader()
    if (!reader) return ""
    const chunks: Uint8Array[] = []
    const state = { size: 0 }
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      state.size += value.byteLength
      if (state.size > MAX_DOCUMENT_BYTES) {
        await reader.cancel().catch(() => undefined)
        throw new DiscoveryRejectedError("document_too_large")
      }
      chunks.push(value)
    }
    const joined = new Uint8Array(state.size)
    chunks.reduce((offset, chunk) => {
      joined.set(chunk, offset)
      return offset + chunk.byteLength
    }, 0)
    return new TextDecoder().decode(joined)
  }

  function assertIssuerBinding(document: DiscoveryDocument, documentUrl: string): void {
    if (document.issuer.includes("{")) throw new DiscoveryRejectedError("templated_issuer")
    if (document.issuer.replace(/\/+$/, "") !== expectedIssuerFor(documentUrl)) {
      throw new DiscoveryRejectedError("issuer_mismatch")
    }
  }

  async function load(documentUrl: string): Promise<DiscoveryDocument> {
    const response = await UrlValidation.safeFetchPinned(
      documentUrl,
      { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) },
      { maxRedirects: 0, userAgent: OIDC_USER_AGENT },
    )
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined)
      throw new DiscoveryHttpError(response.status)
    }
    const document = DiscoveryDocument.parse(JSON.parse(await readCapped(response)))
    for (const endpoint of [
      document.issuer,
      document.authorization_endpoint,
      document.token_endpoint,
      document.jwks_uri,
      document.end_session_endpoint,
      document.userinfo_endpoint,
      document.device_authorization_endpoint,
    ]) {
      if (endpoint) requireHttpTransport(endpoint)
    }
    assertIssuerBinding(document, documentUrl)
    return document
  }

  export function fetch(discoveryUrl: string): Promise<DiscoveryDocument> {
    const documentUrl = documentUrlFor(discoveryUrl)
    const now = Date.now()
    const cached = cache.get(documentUrl)
    if (cached && now - cached.fetchedAt < CACHE_TTL_MS) return cached.document

    const document = load(documentUrl)
    const entry: CacheEntry = { document, fetchedAt: now }
    cache.set(documentUrl, entry)
    document.catch(() => {
      if (cache.get(documentUrl) === entry) cache.delete(documentUrl)
    })
    return document
  }

  export function supportsLogout(doc: DiscoveryDocument): boolean {
    return !!doc.end_session_endpoint
  }

  export function clearCache(): void {
    cache.clear()
  }
}
