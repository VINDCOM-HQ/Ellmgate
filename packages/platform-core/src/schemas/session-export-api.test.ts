import { describe, expect, it } from "bun:test"
import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"
import { SessionExportApi } from "./session-export-api"

const EXCHANGES = join(import.meta.dir, "..", "..", "..", "sdk", "contract", "v1", "exchanges")

const Exchange = z.object({
  operationId: z.string(),
  request: z.object({ body: z.unknown().optional() }),
  response: z.object({ status: z.number().int(), body: z.unknown().optional() }),
})

const enveloped = (schema: z.ZodType) => z.strictObject({ data: schema })

const SUCCESS: Readonly<Record<string, z.ZodType>> = {
  getSessionExportPolicy: enveloped(SessionExportApi.PolicyStatus),
  previewSessionExport: enveloped(SessionExportApi.Preview),
  createSessionExport: enveloped(SessionExportApi.Receipt),
  listSessionExports: SessionExportApi.SummaryList,
  searchSessionExportAudience: enveloped(SessionExportApi.AudienceCandidates),
  revokeSessionExport: enveloped(SessionExportApi.Revocation),
}

const REQUEST: Readonly<Record<string, z.ZodType>> = {
  previewSessionExport: SessionExportApi.PreviewRequest,
  createSessionExport: SessionExportApi.CreateRequest,
}

function exchanges() {
  return readdirSync(EXCHANGES)
    .filter((file) => file.endsWith(".json"))
    .map((file) => ({ file, exchange: Exchange.parse(JSON.parse(readFileSync(join(EXCHANGES, file), "utf8"))) }))
    .filter(({ exchange }) => exchange.operationId in SUCCESS)
}

function listed(): SessionExportApi.SummaryList {
  const found = exchanges().find(({ exchange }) => exchange.operationId === "listSessionExports")
  return SessionExportApi.SummaryList.parse(found?.exchange.response.body)
}

describe("session export engine API schemas", () => {
  it("covers every session export operation with a recorded exchange", () => {
    const covered = new Set(exchanges().map(({ exchange }) => exchange.operationId))
    expect([...covered].sort()).toEqual(Object.keys(SUCCESS).sort())
  })

  for (const { file, exchange } of exchanges()) {
    it(`parses the recorded bodies of ${file}`, () => {
      const response = SUCCESS[exchange.operationId]
      if (exchange.response.status < 300 && response) {
        expect(response.safeParse(exchange.response.body).success).toBe(true)
      }
      const request = REQUEST[exchange.operationId]
      if (request && exchange.request.body !== undefined) {
        expect(request.safeParse(exchange.request.body).success).toBe(true)
      }
    })
  }

  it("lists exports as a cursor page, never as a bare array or an exports field", () => {
    const page = listed()
    expect(page.nextCursor).toBeNull()
    expect(SessionExportApi.SummaryList.safeParse(page.data).success).toBe(false)
    expect(SessionExportApi.SummaryList.safeParse({ exports: page.data }).success).toBe(false)
  })

  it("refuses a summary with an unknown status or a missing permission block", () => {
    const [summary] = listed().data
    expect(summary).toBeDefined()
    if (!summary) return
    expect(SessionExportApi.Summary.safeParse(summary).success).toBe(true)
    expect(SessionExportApi.Summary.safeParse({ ...summary, status: "purged" }).success).toBe(false)
    const { permissions: _permissions, ...withoutPermissions } = summary
    expect(SessionExportApi.Summary.safeParse(withoutPermissions).success).toBe(false)
  })

  it("never accepts an import grant in a share request", () => {
    const request = {
      previewId: "0123456789abcdef0123456789abcdef",
      audience: { users: [], roles: [], departments: [], access: "view_import" },
    }
    expect(SessionExportApi.CreateRequest.safeParse(request).success).toBe(false)
  })
})
