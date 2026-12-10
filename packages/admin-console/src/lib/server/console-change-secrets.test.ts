import { describe, expect, it } from "bun:test"
import { ConsoleChangeFields } from "./console-change-fields"
import { withoutResealedSecrets, type SecretOpeners } from "./console-change-secrets"

const TENANT = "a1000000-0000-4000-8000-000000000001"

const SEALED: Readonly<Record<string, unknown>> = {
  "seal-1": { apiKey: "sk-one", baseUrl: "https://a.example" },
  "seal-2": { baseUrl: "https://a.example", apiKey: "sk-one" },
  "seal-3": { apiKey: "sk-two", baseUrl: "https://a.example" },
}

const OPENERS: SecretOpeners = {
  models: {
    providerConfigEnc: async (_tenantId, ciphertext) => {
      if (!(ciphertext in SEALED)) throw new Error("unreadable")
      return SEALED[ciphertext]
    },
  },
}

async function recordedFields(before: Record<string, unknown>, after: Record<string, unknown>): Promise<string[]> {
  const settled = await withoutResealedSecrets("models", TENANT, before, after, OPENERS)
  return ConsoleChangeFields.changeDetail("models", { before, after: settled }).fields.slice()
}

describe("withoutResealedSecrets", () => {
  it("does not list a secret that was sealed again with the same value", async () => {
    expect(
      await recordedFields({ name: "a", providerConfigEnc: "seal-1" }, { name: "b", providerConfigEnc: "seal-2" }),
    ).toEqual(["name"])
  })

  it("lists a secret whose value really changed", async () => {
    expect(await recordedFields({ providerConfigEnc: "seal-1" }, { providerConfigEnc: "seal-3" })).toEqual([
      "providerConfig",
    ])
  })

  it("lists the secret when either value cannot be opened", async () => {
    expect(await recordedFields({ providerConfigEnc: "seal-1" }, { providerConfigEnc: "tampered" })).toEqual([
      "providerConfig",
    ])
  })

  it("never puts a decrypted value into the recorded snapshot", async () => {
    const after = await withoutResealedSecrets(
      "models",
      TENANT,
      { providerConfigEnc: "seal-1" },
      { providerConfigEnc: "seal-2" },
      OPENERS,
    )
    const snapshot = ConsoleChangeFields.snapshot("models", after)
    expect(JSON.stringify(snapshot)).not.toContain("sk-one")
    expect(snapshot.values).toEqual({ providerConfig: ConsoleChangeFields.MASKED })
  })

  it("leaves resources without sealed columns, creates and deletes untouched", async () => {
    const after = { providerConfigEnc: "seal-2" }
    expect(await withoutResealedSecrets("roles", TENANT, { providerConfigEnc: "seal-1" }, after, OPENERS)).toBe(after)
    expect(await withoutResealedSecrets("models", TENANT, null, after, OPENERS)).toBe(after)
    expect(await withoutResealedSecrets("models", TENANT, after, null, OPENERS)).toBeNull()
  })
})
