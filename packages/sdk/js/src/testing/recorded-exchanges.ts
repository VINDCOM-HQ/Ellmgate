import { readdirSync, readFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { z } from "zod"

const SDK_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..")
export const CONTRACT_DIR = path.join(SDK_ROOT, "contract", "v1")
export const EXCHANGE_DIR = path.join(CONTRACT_DIR, "exchanges")
export const SPEC_FILE = path.join(SDK_ROOT, "openapi.v1.json")
const CATALOG_FILE = path.join(CONTRACT_DIR, "route-catalog.json")

export const RecordedExchange = z.object({
  operationId: z.string().regex(/^[a-z][a-zA-Z0-9]*$/),
  request: z.object({
    pathParams: z.record(z.string(), z.string()).optional(),
    query: z.record(z.string(), z.string()).optional(),
    headers: z.record(z.string(), z.string()),
    body: z.unknown().optional(),
  }),
  response: z.object({ status: z.number().int(), body: z.unknown().optional() }),
})
export type RecordedExchange = z.infer<typeof RecordedExchange> & { readonly name: string; readonly case: string }

const CatalogRoute = z.looseObject({
  method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]),
  path: z.string().startsWith("/api/v1/"),
  operationId: z.string(),
  workspaceScoped: z.boolean(),
})
export type CatalogRoute = z.infer<typeof CatalogRoute>
const Catalog = z.looseObject({ routes: z.array(CatalogRoute) })

const StreamResponses = z.looseObject({
  paths: z.record(
    z.string(),
    z.record(
      z.string(),
      z.looseObject({
        operationId: z.string().optional(),
        responses: z
          .record(z.string(), z.looseObject({ content: z.record(z.string(), z.unknown()).optional() }))
          .optional(),
      }),
    ),
  ),
})

function readJson(file: string): unknown {
  return JSON.parse(readFileSync(file, "utf8"))
}

function exchangeFrom(file: string): RecordedExchange {
  const name = path.basename(file, ".json")
  const parsed = RecordedExchange.parse(readJson(path.join(EXCHANGE_DIR, file)))
  if (!name.startsWith(`${parsed.operationId}.`)) throw new Error(`${file} does not name its operation`)
  return { ...parsed, name, case: name.slice(parsed.operationId.length + 1) }
}

export function loadRecordedExchanges(): readonly RecordedExchange[] {
  return readdirSync(EXCHANGE_DIR)
    .filter((file) => file.endsWith(".json"))
    .sort()
    .map(exchangeFrom)
}

export function loadRouteCatalog(): readonly CatalogRoute[] {
  return Catalog.parse(readJson(CATALOG_FILE)).routes
}

export function loadStreamingOperations(): ReadonlySet<string> {
  const spec = StreamResponses.parse(readJson(SPEC_FILE))
  return new Set(
    Object.values(spec.paths)
      .flatMap((item) => Object.values(item))
      .filter((operation) => operation.responses?.["200"]?.content?.["text/event-stream"] !== undefined)
      .flatMap((operation) => (operation.operationId ? [operation.operationId] : [])),
  )
}

export function recordedExchange(operationId: string, recordedCase: string): RecordedExchange {
  const found = loadRecordedExchanges().find((entry) => entry.name === `${operationId}.${recordedCase}`)
  if (!found) throw new Error(`no recorded exchange ${operationId}.${recordedCase}`)
  return found
}
