import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { isProofDirectoryDomain, purgeProofDirectoryUsers } from "./proof-directory-cleanup"

const SERVER_DIR = import.meta.dir

describe("proof directory cleanup", () => {
  it("GUARD: only .test domains are accepted", () => {
    for (const domain of ["people-proof.test", "loop-proof.test", "a-b-1.test"]) {
      expect(`${domain}:${isProofDirectoryDomain(domain)}`).toBe(`${domain}:true`)
    }
    for (const domain of ["vindcom.com.au", "example.com", "test", ".test", "evil.test.com", ""]) {
      expect(`${domain}:${isProofDirectoryDomain(domain)}`).toBe(`${domain}:false`)
    }
  })

  it("GUARD: purging a real domain throws rather than deleting anything", async () => {
    const sql = (() => {
      throw new Error("sql must not be touched for a rejected domain")
    }) as never
    await expect(purgeProofDirectoryUsers(sql, "vindcom.com.au")).rejects.toThrow(/non-\.test domain/)
  })

  it("GUARD: the delete is narrowed to unowned, passwordless, oidc directory rows", () => {
    const source = readFileSync(join(SERVER_DIR, "proof-directory-cleanup.ts"), "utf8")
    expect(source).toContain("auth_source = 'oidc'")
    expect(source).toContain("password_hash IS NULL")
    expect(source).toContain("is_owner = false")
    expect(source).toContain("email LIKE ${suffix}")
  })
})
