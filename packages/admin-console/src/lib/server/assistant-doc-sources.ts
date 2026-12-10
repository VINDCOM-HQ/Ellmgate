import { lookup } from "node:dns/promises"
import { and, asc, eq } from "drizzle-orm"
import { z } from "zod"
import { UrlValidation } from "@vindcom/platform-core/security/url-validation"
import { ApiError } from "#lib/server/api-utils.ts"
import { withTenantDbTransaction } from "#db"
import { consoleAssistantDocSourceTable } from "#schema"
import { OFFICIAL_DOCS_ORIGIN, searchOfficialDocs, type OfficialDocsSearchResult } from "#lib/server/official-docs-search.ts"

export const OFFICIAL_DOCUMENTATION = {
  name: "Ellmgate docs",
  url: OFFICIAL_DOCS_ORIGIN,
  kind: "search" as const,
}

const SOURCE_LIMIT = 20
const NAME_LIMIT = 80
const URL_LIMIT = 2048
const PAGE_BYTES = 200_000
const EXCERPT_LIMIT = 500
const READ_TIMEOUT_MS = 8_000

const BLOCKED_HOSTS = new Set(["localhost", "metadata.google.internal", "metadata.goog"])

export type PinnedDocumentationSource = {
  id: string
  name: string
  url: string
  kind: "page"
}

export type PinnedPageRead =
  | { name: string; url: string; excerpt: string }
  | { error: string }

export type ConsoleDocumentationResult = OfficialDocsSearchResult & {
  pinned: Array<{ name: string; url: string }>
  page?: PinnedPageRead
}

export function documentationNameIssue(value: string): string | null {
  const name = value.trim().replace(/\s+/g, " ")
  if (name.length === 0 || /[\u0000-\u001F\u007F]/.test(name)) return "Enter a name."
  if (name.length > NAME_LIMIT) return "Use a shorter name."
  return null
}

export function documentationName(value: string): string {
  return value.trim().replace(/\s+/g, " ")
}

export function documentationUrlIssue(value: string): string | null {
  const trimmed = value.trim()
  if (trimmed.length === 0 || trimmed.length > URL_LIMIT) return "Enter an https URL."
  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    return "Enter an https URL."
  }
  if (url.protocol !== "https:") return "Enter an https URL."
  if (url.username !== "" || url.password !== "") return "That address is not allowed."
  if (url.port !== "" && url.port !== "443") return "That address is not allowed."
  const host = url.hostname.toLowerCase()
  if (host === "docs.ellmgate.ai" || host.endsWith(".docs.ellmgate.ai")) {
    return "The official Ellmgate docs are already included."
  }
  if (blockedDocumentationHost(host) || url.pathname.includes("..") || url.pathname.includes("\\")) {
    return "That address is not allowed."
  }
  return null
}

export function normalizeDocumentationUrl(value: string): string {
  const url = new URL(value.trim())
  url.hash = ""
  url.hostname = url.hostname.toLowerCase()
  if (url.pathname.length > 1 && url.pathname.endsWith("/")) url.pathname = url.pathname.replace(/\/+$/, "")
  return url.toString()
}

export function documentationAddressIssue(addresses: readonly string[]): string | null {
  if (addresses.length === 0) return "That address could not be checked."
  try {
    for (const address of addresses) UrlValidation.assertResolvedAddressAllowed(address)
  } catch {
    return "That address is not allowed."
  }
  return null
}

export function findPinnedDocumentation(
  url: string,
  sources: readonly PinnedDocumentationSource[],
): PinnedDocumentationSource | undefined {
  if (documentationUrlIssue(url)) return undefined
  const normalized = normalizeDocumentationUrl(url)
  return sources.find((source) => source.url === normalized)
}

export function documentationExcerpt(value: string): string {
  const withoutBlocks = value.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ")
  const plain = withoutBlocks
    .replace(/<[^>]*>/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim()
  if (plain.length <= EXCERPT_LIMIT) return plain
  const sliced = plain.slice(0, EXCERPT_LIMIT)
  const boundary = sliced.lastIndexOf(" ")
  return (boundary > 40 ? sliced.slice(0, boundary) : sliced).trim()
}

export async function listPinnedDocumentation(tenantId: string): Promise<PinnedDocumentationSource[]> {
  return withTenantDbTransaction(tenantId, async (tx) => {
    const rows = await tx
      .select({
        id: consoleAssistantDocSourceTable.id,
        name: consoleAssistantDocSourceTable.name,
        url: consoleAssistantDocSourceTable.url,
      })
      .from(consoleAssistantDocSourceTable)
      .where(eq(consoleAssistantDocSourceTable.tenantId, tenantId))
      .orderBy(asc(consoleAssistantDocSourceTable.createdAt))
    return rows.map((row) => ({ ...row, kind: "page" as const }))
  })
}

export const DocumentationSourceInput = z.strictObject({
  name: z.string().min(1).max(NAME_LIMIT),
  url: z.string().min(1).max(URL_LIMIT),
})

export type DocumentationSourceInput = z.infer<typeof DocumentationSourceInput>

async function checkedDocumentationSource(input: DocumentationSourceInput): Promise<DocumentationSourceInput> {
  const nameIssue = documentationNameIssue(input.name)
  if (nameIssue) throw new ApiError(400, nameIssue, "invalid_doc_source")
  const urlIssue = documentationUrlIssue(input.url)
  if (urlIssue) throw new ApiError(400, urlIssue, "invalid_doc_source")
  const url = normalizeDocumentationUrl(input.url)
  const hostIssue = await documentationHostIssue(new URL(url).hostname)
  if (hostIssue) throw new ApiError(400, hostIssue, "invalid_doc_source")
  return { name: documentationName(input.name), url }
}

async function insertDocumentationSource(
  tenantId: string,
  source: DocumentationSourceInput & { id?: string },
): Promise<PinnedDocumentationSource> {
  try {
    return await withTenantDbTransaction(tenantId, async (tx) => {
      const existing = await tx
        .select({ url: consoleAssistantDocSourceTable.url })
        .from(consoleAssistantDocSourceTable)
        .where(eq(consoleAssistantDocSourceTable.tenantId, tenantId))
      if (existing.some((row) => row.url === source.url)) {
        throw new ApiError(409, "That page is already listed.", "doc_source_exists")
      }
      if (existing.length >= SOURCE_LIMIT) {
        throw new ApiError(409, "Remove a page before adding another.", "doc_source_limit")
      }
      const [created] = await tx
        .insert(consoleAssistantDocSourceTable)
        .values({ ...source, tenantId })
        .returning({
          id: consoleAssistantDocSourceTable.id,
          name: consoleAssistantDocSourceTable.name,
          url: consoleAssistantDocSourceTable.url,
        })
      if (!created) throw new ApiError(500, "Could not add that page.")
      return { ...created, kind: "page" as const }
    })
  } catch (error) {
    if (error instanceof ApiError) throw error
    if (uniqueViolation(error)) throw new ApiError(409, "That page is already listed.", "doc_source_exists")
    throw error
  }
}

export async function addDocumentationSource(
  tenantId: string,
  input: DocumentationSourceInput,
): Promise<PinnedDocumentationSource> {
  return insertDocumentationSource(tenantId, await checkedDocumentationSource(input))
}

export async function recreateDocumentationSource(
  tenantId: string,
  id: string,
  input: DocumentationSourceInput,
): Promise<PinnedDocumentationSource> {
  return insertDocumentationSource(tenantId, { ...(await checkedDocumentationSource(input)), id })
}

export async function lockedDocumentationSource(
  tenantId: string,
  sourceId: string,
): Promise<DocumentationSourceInput | null> {
  return withTenantDbTransaction(tenantId, async (tx) => {
    await tx
      .select({ id: consoleAssistantDocSourceTable.id })
      .from(consoleAssistantDocSourceTable)
      .where(eq(consoleAssistantDocSourceTable.tenantId, tenantId))
      .for("update")
    const [row] = await tx
      .select({ name: consoleAssistantDocSourceTable.name, url: consoleAssistantDocSourceTable.url })
      .from(consoleAssistantDocSourceTable)
      .where(and(eq(consoleAssistantDocSourceTable.tenantId, tenantId), eq(consoleAssistantDocSourceTable.id, sourceId)))
    return row ?? null
  })
}

export async function removeDocumentationSource(
  tenantId: string,
  sourceId: string,
): Promise<PinnedDocumentationSource> {
  const [removed] = await withTenantDbTransaction(tenantId, (tx) =>
    tx
      .delete(consoleAssistantDocSourceTable)
      .where(and(eq(consoleAssistantDocSourceTable.tenantId, tenantId), eq(consoleAssistantDocSourceTable.id, sourceId)))
      .returning({
        id: consoleAssistantDocSourceTable.id,
        name: consoleAssistantDocSourceTable.name,
        url: consoleAssistantDocSourceTable.url,
      }),
  )
  if (!removed) throw new ApiError(404, "Documentation page not found", "not_found")
  return { ...removed, kind: "page" as const }
}

export async function searchConsoleDocumentation(
  tenantId: string,
  input: { query: string; url?: string },
): Promise<ConsoleDocumentationResult> {
  const pinned = await listPinnedDocumentation(tenantId)
  const searched = await searchOfficialDocs(input.query)
  const page = input.url ? await readPinnedDocumentation(input.url, pinned) : undefined
  return {
    ...searched,
    pinned: pinned.map((source) => ({ name: source.name, url: source.url })),
    ...(page ? { page } : {}),
  }
}

export function pinnedPromptLines(sources: ReadonlyArray<{ name: string; url: string }>): string[] {
  if (sources.length === 0) return []
  return [
    "Pinned documentation pages. Read one by calling search_official_docs with its url. Cite only these URLs and https://docs.ellmgate.ai results from that tool:",
    ...sources.map((source) => `- ${source.name}: ${source.url}`),
  ]
}

async function readPinnedDocumentation(
  url: string,
  sources: readonly PinnedDocumentationSource[],
): Promise<PinnedPageRead> {
  const matched = findPinnedDocumentation(url, sources)
  if (!matched) return { error: "That page is not a saved documentation source." }
  try {
    const response = await UrlValidation.safeFetchPinned(matched.url, {
      signal: AbortSignal.timeout(READ_TIMEOUT_MS),
      headers: { accept: "text/html, text/plain;q=0.9" },
    })
    if (!response.ok) return { error: "That page could not be read." }
    const type = (response.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase()
    if (type !== "text/html" && type !== "text/plain") return { error: "That page could not be read." }
    const text = await limitedText(response, PAGE_BYTES)
    return { name: matched.name, url: matched.url, excerpt: documentationExcerpt(text) }
  } catch {
    return { error: "That page could not be read." }
  }
}

async function documentationHostIssue(hostname: string): Promise<string | null> {
  try {
    const records = await lookup(hostname, { all: true, verbatim: true })
    return documentationAddressIssue(records.map((record) => record.address))
  } catch {
    return "That address could not be checked."
  }
}

function blockedDocumentationHost(host: string): boolean {
  if (BLOCKED_HOSTS.has(host) || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) {
    return true
  }
  return host.includes(":") || /^\d{1,3}(\.\d{1,3}){3}$/.test(host)
}

async function limitedText(response: Response, limit: number): Promise<string> {
  const reader = response.body?.getReader()
  if (!reader) return ""
  const chunks: Uint8Array[] = []
  let total = 0
  while (total < limit) {
    const next = await reader.read()
    if (next.done) break
    const value = next.value
    chunks.push(value)
    total += value.byteLength
  }
  await reader.cancel()
  const bytes = new Uint8Array(Math.min(total, limit))
  let offset = 0
  for (const chunk of chunks) {
    const room = bytes.byteLength - offset
    if (room <= 0) break
    const slice = chunk.byteLength > room ? chunk.subarray(0, room) : chunk
    bytes.set(slice, offset)
    offset += slice.byteLength
  }
  return new TextDecoder().decode(bytes)
}

function uniqueViolation(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false
  if ("code" in error && error.code === "23505") return true
  if ("cause" in error) return uniqueViolation(error.cause)
  return false
}
