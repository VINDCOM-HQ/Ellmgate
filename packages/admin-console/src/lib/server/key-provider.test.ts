import { describe, it, expect } from "bun:test"
import { KEY_PROVIDERS, keyProviderSchema } from "#runtime-env"

describe("KEY_PROVIDER", () => {
  it("rejects the retired remote key service option", () => {
    expect(keyProviderSchema.safeParse("remote").success).toBe(false)
    expect(KEY_PROVIDERS).not.toContain("remote")
  })

  it("accepts every supported key provider", () => {
    for (const id of ["builtin", "vault", "aws-kms", "azure-kv", "onepassword", "bitwarden"]) {
      expect(keyProviderSchema.safeParse(id).success).toBe(true)
    }
  })

  it("rejects an unknown key provider", () => {
    expect(keyProviderSchema.safeParse("kms").success).toBe(false)
  })
})
