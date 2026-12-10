import { createRequire } from "node:module"
import { pagefindWasmGzipBase64 } from "#lib/server/vendor/pagefind-en-au-1.5.2.wasm.ts"

type PagefindClient = {
  init: () => Promise<void>
  search: (term: string) => Promise<{
    results: Array<{ data: () => Promise<{ meta?: { title?: string }; url?: string; excerpt?: string }> }>
  }>
}

const require = createRequire(import.meta.url)
const { createInstance } = require("./vendor/pagefind-1.5.2.js") as {
  createInstance: (options: { basePath: string; language: string }) => PagefindClient
}

export const OFFICIAL_DOCS_ORIGIN = "https://docs.ellmgate.ai"
const PAGEFIND_BASE = `${OFFICIAL_DOCS_ORIGIN}/pagefind/`
const RESULT_LIMIT = 5
const EXCERPT_LIMIT = 280
const QUERY_LIMIT = 200
const SEARCH_TIMEOUT_MS = 8_000

const pagefindWasmGzip = Uint8Array.from(Buffer.from(pagefindWasmGzipBase64, "base64"))

export type OfficialDocHit = {
  title: string
  url: string
  excerpt: string
}

export type OfficialDocsSearchResult = {
  source: typeof OFFICIAL_DOCS_ORIGIN
  results: OfficialDocHit[]
  error?: string
}

type DocRow = {
  title?: string
  url?: string
  excerpt?: string
}

let originalFetch: typeof fetch | null = null
let clientPromise: Promise<PagefindClient> | null = null

export function isDocsPagefindUrl(value: string): boolean {
  return docsUrl(value, "/pagefind/")
}

export function isOfficialDocsPageUrl(value: string): boolean {
  return docsUrl(value, "/")
}

export function officialDocsHits(rows: DocRow[]): OfficialDocHit[] {
  const hits: OfficialDocHit[] = []
  for (const row of rows) {
    if (!row.url || !isOfficialDocsPageUrl(row.url)) continue
    hits.push({
      title: clip(plain(row.title) || "Ellmgate docs", 120),
      url: row.url,
      excerpt: clip(plain(row.excerpt), EXCERPT_LIMIT),
    })
    if (hits.length >= RESULT_LIMIT) break
  }
  return hits
}

export async function searchOfficialDocs(query: string): Promise<OfficialDocsSearchResult> {
  const term = query.trim().slice(0, QUERY_LIMIT)
  if (term.length === 0) return { source: OFFICIAL_DOCS_ORIGIN, results: [] }
  installFetchGuard()
  try {
    const found = await withTimeout(client().then((pagefind) => pagefind.search(term)))
    const rows: DocRow[] = []
    for (const hit of found.results.slice(0, RESULT_LIMIT)) {
      const data = await withTimeout(hit.data())
      rows.push({ title: data.meta?.title, url: data.url, excerpt: data.excerpt })
    }
    return { source: OFFICIAL_DOCS_ORIGIN, results: officialDocsHits(rows) }
  } catch {
    clientPromise = null
    return { source: OFFICIAL_DOCS_ORIGIN, results: [], error: "Official docs search is unavailable." }
  }
}

function client(): Promise<PagefindClient> {
  if (!clientPromise) {
    const created = createInstance({ basePath: PAGEFIND_BASE, language: "en-au" })
    clientPromise = created.init().then(() => created)
  }
  return clientPromise
}

function installFetchGuard(): void {
  if (originalFetch) return
  const current = globalThis.fetch.bind(globalThis)
  originalFetch = current
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = requestUrl(input)
    if (isVendoredWasmUrl(url)) {
      return Promise.resolve(new Response(pagefindWasmGzip, { status: 200 }))
    }
    if (isDocsPagefindUrl(url)) {
      return current(input, { ...init, redirect: "error" })
    }
    return current(input, init)
  }) as typeof fetch
}

function isVendoredWasmUrl(value: string): boolean {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return false
  }
  return url.protocol === "https:" && url.hostname === "docs.ellmgate.ai" && url.pathname.startsWith("/pagefind/wasm.")
}

function docsUrl(value: string, pathPrefix: string): boolean {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return false
  }
  if (url.protocol !== "https:" || url.hostname !== "docs.ellmgate.ai") return false
  if (url.port !== "" && url.port !== "443") return false
  if (url.username !== "" || url.password !== "") return false
  if (!url.pathname.startsWith(pathPrefix)) return false
  if (url.pathname.includes("..") || url.pathname.includes("\\")) return false
  return true
}

function plain(value: string | undefined): string {
  if (!value) return ""
  return value
    .replace(/<[^>]*>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim()
}

function clip(value: string, limit: number): string {
  if (value.length <= limit) return value
  const sliced = value.slice(0, limit)
  const boundary = sliced.lastIndexOf(" ")
  return (boundary > 40 ? sliced.slice(0, boundary) : sliced).trim()
}

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input
  if (input instanceof URL) return input.href
  return input.url
}

function withTimeout<T>(work: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout")), SEARCH_TIMEOUT_MS)
    work.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error: unknown) => {
        clearTimeout(timer)
        reject(error)
      },
    )
  })
}
