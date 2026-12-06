import { describe, it, expect } from "bun:test"
import { getActiveRlsTransaction, runWithRlsScope } from "./rls-scope-storage"

describe("rls scope storage", () => {
  it("returns null outside tenant scope", () => {
    expect(getActiveRlsTransaction()).toBeNull()
  })

  it("exposes active transaction inside scope", () => {
    const mockTx = { execute: async () => undefined }
    runWithRlsScope({ tx: mockTx, mode: "tenant", tenantId: "00000000-0000-4000-8000-000000000001" }, () => {
      expect(getActiveRlsTransaction()).toBe(mockTx)
    })
    expect(getActiveRlsTransaction()).toBeNull()
  })
})
