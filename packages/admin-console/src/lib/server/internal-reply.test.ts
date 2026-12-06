import { describe, expect, it } from "bun:test"
import { z } from "zod"
import { internalData, internalEnterpriseData, internalNoContent, internalReply } from "./internal-reply"

describe("internal reply", () => {
  it("wraps the body in the data envelope with the contract status and no-store", async () => {
    const response = internalData("gateway.deployment", { tenantId: "22222222-2222-4222-8222-222222222222" })
    expect(response.status).toBe(200)
    expect(response.headers.get("Cache-Control")).toBe("no-store")
    expect(await response.json()).toEqual({ data: { tenantId: "22222222-2222-4222-8222-222222222222" } })
  })

  it("answers accepted ingest with 202 from the contract", async () => {
    const response = internalData("gateway.audit", { accepted: 1 })
    expect(response.status).toBe(202)
    expect(await response.json()).toEqual({ data: { accepted: 1 } })
  })

  it("lets a replayed ingest answer 200 with the original body", () => {
    expect(internalData("gateway.quota.record", { duplicate: true }, 200).status).toBe(200)
  })

  it("refuses a body that breaks the contract instead of sending it", () => {
    expect(() => internalData("gateway.deployment", { tenant_id: "22222222-2222-4222-8222-222222222222" })).toThrow()
    expect(() => internalReply("gateway.deployment", { tenantId: "22222222-2222-4222-8222-222222222222" })).toThrow()
  })

  it("refuses a route the console does not serve", () => {
    expect(() => internalData("console.webSearch.health", {})).toThrow()
  })

  it("answers a body-less route with its catalogued 204 and no-store", async () => {
    const response = internalNoContent("gateway.sessionExports.delete")
    expect(response.status).toBe(204)
    expect(response.headers.get("Cache-Control")).toBe("no-store")
    expect(await response.text()).toBe("")
  })

  it("refuses an empty reply on a route that answers JSON", () => {
    expect(() => internalNoContent("gateway.deployment")).toThrow()
    expect(() => internalNoContent("console.webSearch.health")).toThrow()
  })

  it("answers an Enterprise route with the module's schema, the catalogued status and no-store", async () => {
    const Stored = z.strictObject({ accepted: z.number() })
    const response = internalEnterpriseData("gateway.evals.runs.results", Stored, { accepted: 2 }, { location: "/x" })
    expect(response.status).toBe(201)
    expect(response.headers.get("Cache-Control")).toBe("no-store")
    expect(response.headers.get("location")).toBe("/x")
    expect(await response.json()).toEqual({ data: { accepted: 2 } })
    expect(internalEnterpriseData("gateway.evals.claim", Stored.nullable(), null).status).toBe(200)
  })

  it("refuses an Enterprise reply outside the module schema or on a Community route", () => {
    const Stored = z.strictObject({ accepted: z.number() })
    expect(() => internalEnterpriseData("gateway.evals.runs.results", Stored, { accepted: "2" })).toThrow()
    expect(() => internalEnterpriseData("gateway.deployment", Stored, { accepted: 1 })).toThrow()
  })
})
