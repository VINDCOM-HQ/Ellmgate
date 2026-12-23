import { beforeAll, describe, expect, test } from "bun:test"
import { LlmConfig } from "@vindcom/platform-core/schemas/llm-config"
import {
  createCertificateAuthority,
  issueLeafCertificate,
  validFor,
  type PkiIdentity,
} from "@vindcom/platform-core/testing/test-pki"
import { validateOllamaEndpointChange, validateProviderConfig } from "./llm-config-validator"

const connection = {
  authType: "local",
  baseURL: "https://ollama.example.com:11443",
  apiKey: "test-proxy-credential",
} as const

const native = { ...connection, ollamaTransport: "native", ollamaContextTokens: 16_384 } as const

describe("Ollama provider settings", () => {
  let authority: PkiIdentity
  let leaf: PkiIdentity

  beforeAll(async () => {
    authority = await createCertificateAuthority("Ollama provider test authority")
    leaf = await issueLeafCertificate({
      name: "ollama.example.com",
      issuer: authority,
      subjectAltNames: [{ type: "dns", value: "ollama.example.com" }],
      validity: validFor(60_000),
    })
  })

  test("keeps existing proxy-backed Ollama configurations valid", () => {
    expect(LlmConfig.ProviderConfigInput.parse(connection)).toEqual(connection)
    expect(() => validateProviderConfig(connection, "ollama")).not.toThrow()
  })

  test("retains validated native fields in the persisted provider config schema", () => {
    const config = { ...native, ollamaCaPem: authority.certPem }
    expect(LlmConfig.ProviderConfigInput.parse(config)).toEqual(config)
    expect(LlmConfig.ProviderConfig.parse(config)).toMatchObject(config)
    expect(() => validateProviderConfig(config, "ollama")).not.toThrow()
  })

  test.each([0, -1, 1.5, 262_145, "16384"])("rejects invalid context size %p", (size) => {
    const config = { ...native, ollamaContextTokens: size }
    expect(LlmConfig.ProviderConfigInput.safeParse(config).success).toBe(false)
    expect(() => validateProviderConfig(config, "ollama")).toThrow()
  })

  test("requires native transport before accepting a runtime context size", () => {
    const config = { ...connection, ollamaTransport: "openai-compatible", ollamaContextTokens: 16_384 }
    expect(() => validateProviderConfig(config, "ollama")).toThrow()
  })

  test("rejects Ollama-specific configuration on a different provider", () => {
    expect(() => validateProviderConfig(native, "openai-compatible")).toThrow()
  })

  test("requires HTTPS and a bearer credential for native Ollama", () => {
    expect(() => validateProviderConfig({ ...native, baseURL: undefined }, "ollama")).toThrow()
    expect(() => validateProviderConfig({ ...native, baseURL: "http://ollama.example.com:11443" }, "ollama")).toThrow()
    expect(() => validateProviderConfig({ ...native, apiKey: undefined }, "ollama")).toThrow()
  })

  test("requires HTTPS and a bearer credential for an Ollama custom CA", () => {
    const config = { ...connection, ollamaCaPem: authority.certPem }
    expect(() => validateProviderConfig(config, "ollama")).not.toThrow()
    expect(() => validateProviderConfig({ ...config, baseURL: "http://ollama.example.com:11443" }, "ollama")).toThrow()
    expect(() => validateProviderConfig({ ...config, apiKey: undefined }, "ollama")).toThrow()
  })

  test("keeps the provider credential and PEM out of the model API response", () => {
    const config = { ...native, ollamaCaPem: authority.certPem }
    const masked = LlmConfig.maskProviderConfig(config)
    expect(masked).toMatchObject({ hasApiKey: true, hasOllamaCa: true, ollamaContextTokens: 16_384 })
    expect(masked).not.toHaveProperty("apiKey")
    expect(masked).not.toHaveProperty("ollamaCaPem")
  })

  test("requires explicit credentials and trust when moving to a new origin", () => {
    const existing = { ...native, ollamaCaPem: authority.certPem }
    const moved = { ...existing, baseURL: "https://other.example.com:11443" }
    expect(() => validateOllamaEndpointChange(existing, moved, {})).toThrow()
    expect(() => validateOllamaEndpointChange(existing, moved, { apiKey: "replacement" })).toThrow()
    expect(() => validateOllamaEndpointChange(existing, moved, {
      apiKey: "replacement",
      ollamaCaPem: authority.certPem,
    })).not.toThrow()
    expect(() => validateOllamaEndpointChange(existing, {
      ...existing,
      baseURL: existing.baseURL + "/v1",
    }, {})).not.toThrow()
  })

  test("rejects malformed PEM, leaf certificates, and files with private keys", () => {
    for (const pem of ["invalid certificate", leaf.certPem, authority.keyPem, authority.certPem + authority.keyPem]) {
      expect(() => validateProviderConfig({ ...connection, ollamaCaPem: pem }, "ollama")).toThrow()
    }
  })
})
