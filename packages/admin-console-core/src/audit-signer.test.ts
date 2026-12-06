import { afterEach, describe, expect, it } from "bun:test"
import {
  AuditSignerUnbound,
  bindAuditRowSigner,
  signAuditRow,
  signAuditRows,
  unbindAuditRowSigner,
} from "./audit-signer"

const ROW = {
  tenantId: "a0000000-0000-4000-8000-000000000001",
  actorId: "a0000000-0000-4000-8000-000000000002",
  action: "create",
  resource: "unit",
  details: { index: 1 },
}

afterEach(() => unbindAuditRowSigner())

describe("audit row signer seam", () => {
  it("refuses to sign while no console signer is bound", async () => {
    await expect(signAuditRow(ROW)).rejects.toBeInstanceOf(AuditSignerUnbound)
  })

  it("adds the bound signer's signature and timestamp without changing the row", async () => {
    bindAuditRowSigner(async (row) => ({ signature: `sig:${row.action}`, signedAt: "2026-11-19T00:00:00.000Z" }))
    const signed = await signAuditRow(ROW)
    expect(signed).toEqual({ ...ROW, signature: "sig:create", signedAt: "2026-11-19T00:00:00.000Z" })
    expect(ROW).not.toHaveProperty("signature")
  })

  it("signs every row of a batch and propagates a signer failure", async () => {
    bindAuditRowSigner(async (row) => {
      if (row.action === "fail") throw new Error("key unavailable")
      return { signature: "sig", signedAt: "2026-11-19T00:00:00.000Z" }
    })
    expect(await signAuditRows([ROW, { ...ROW, action: "update" }])).toHaveLength(2)
    await expect(signAuditRows([ROW, { ...ROW, action: "fail" }])).rejects.toThrow("key unavailable")
  })
})
