import { describe, expect, it } from "bun:test"
import { License } from "@vindcom/platform-core/schemas/license"
import { ApiError } from "#lib/server/api-utils.ts"
import {
  assertAdvancedModelConfigAllowed,
  disabledGatewayDlpConfig,
  disabledSecurityPolicies,
  modelOptionsToStore,
  usesAdvancedModelConfig,
} from "#lib/server/license-guard-pure.ts"

function communityContext() {
  return { features: License.DEFAULT_FEATURES.community }
}

describe("usesAdvancedModelConfig", () => {
  it("treats validated pricing as Community accounting configuration", () => {
    expect(
      usesAdvancedModelConfig({
        providerConfig: {},
        pricing: { inputPerMillion: 3, outputPerMillion: 15, cacheReadPerMillion: 0, cacheWritePerMillion: 0 },
        modelOptions: {},
      }),
    ).toBe(false)
  })

  it("detects model options as advanced", () => {
    expect(
      usesAdvancedModelConfig({
        providerConfig: {},
        pricing: null,
        modelOptions: { maxOutputTokens: 4096 },
      }),
    ).toBe(true)
  })

  it("treats isSmallModel and reasoning flags as basic (not advanced)", () => {
    expect(
      usesAdvancedModelConfig({
        providerConfig: {},
        pricing: null,
        modelOptions: { isSmallModel: true, reasoning: true },
      }),
    ).toBe(false)
  })

  it("treats the input modalities override as basic, so a Community deployment can describe a self-hosted model", () => {
    expect(
      usesAdvancedModelConfig({
        providerConfig: {},
        pricing: null,
        modelOptions: { inputModalities: ["text", "image"], reasoning: false },
      }),
    ).toBe(false)
  })

  it("treats a plain api-key config with no pricing or options as basic", () => {
    expect(
      usesAdvancedModelConfig({
        providerConfig: { apiKey: "sk-xxx" },
        pricing: null,
        modelOptions: {},
      }),
    ).toBe(false)
  })

  it("treats a config with a custom baseURL but no pricing or options as basic", () => {
    expect(
      usesAdvancedModelConfig({
        providerConfig: { baseURL: "http://ollama.internal:11434" },
        pricing: null,
        modelOptions: {},
      }),
    ).toBe(false)
  })
})

describe("assertAdvancedModelConfigAllowed", () => {
  it("allows Community to configure truthful cost rates", () => {
    expect(() =>
      assertAdvancedModelConfigAllowed(communityContext(), {
        providerConfig: {},
        pricing: { inputPerMillion: 3, outputPerMillion: 15, cacheReadPerMillion: 0, cacheWritePerMillion: 0 },
        modelOptions: {},
      }),
    ).not.toThrow()
  })

  it("returns 403 when community tenant sets model options", () => {
    expect(() =>
      assertAdvancedModelConfigAllowed(communityContext(), {
        providerConfig: {},
        pricing: null,
        modelOptions: { maxOutputTokens: 4096 },
      }),
    ).toThrow(new ApiError(403, "Advanced model configuration requires an Enterprise license."))
  })

  it("names the customModels feature on the refusal", () => {
    const refusal = (() => {
      try {
        assertAdvancedModelConfigAllowed(communityContext(), {
          providerConfig: {},
          pricing: null,
          modelOptions: { maxOutputTokens: 4096 },
        })
        return null
      } catch (error) {
        return error
      }
    })()
    expect(refusal).toMatchObject({
      status: 403,
      code: "license_required",
      details: { requirement: "feature", feature: "customModels" },
    })
  })

  it("allows community tenant to set a custom baseURL", () => {
    expect(() =>
      assertAdvancedModelConfigAllowed(communityContext(), {
        providerConfig: { baseURL: "http://ollama.internal:11434" },
        pricing: null,
        modelOptions: {},
      }),
    ).not.toThrow()
  })
})

describe("the Community disabled security blocks", () => {
  it("switches every security policy off", () => {
    const disabled = disabledSecurityPolicies()
    expect(disabled.enabled).toBe(false)
    expect(disabled.secretScanning.enabled).toBe(false)
    expect(disabled.injectionDetection.enabled).toBe(false)
    expect(disabled.redactToolOutputSecrets).toBe(false)
    expect(disabled).not.toHaveProperty("autoApprovePermissions")
    expect(disabled.siemExportEnabled).toBe(false)
  })

  it("serves the gateway a fully disabled DLP config", () => {
    expect(disabledGatewayDlpConfig()).toEqual({
      pciProtection: { enabled: false, action: "redact", validateLuhn: true },
      piiProtection: { enabled: false, action: "redact" },
      termMasking: { enabled: false, terms: [] },
      customPatterns: [],
      secretScanning: { enabled: false, action: "redact" },
      injectionDetection: { enabled: false, action: "warn", sensitivity: "medium" },
      allowlist: [],
      canaryTokens: { enabled: false, action: "alert", plant: null, digests: [] },
    })
  })
})

describe("modelOptionsToStore", () => {
  const stored = { maxOutputTokens: 4096, reasoning: true }

  it("keeps stored Enterprise options for a caller without advanced model configuration", () => {
    expect(modelOptionsToStore(communityContext(), stored, { reasoning: false })).toEqual({
      maxOutputTokens: 4096,
      reasoning: false,
    })
  })

  it("stores the submission as sent for an Enterprise caller", () => {
    expect(
      modelOptionsToStore({ features: License.DEFAULT_FEATURES.enterprise }, stored, { reasoning: false }),
    ).toEqual({ reasoning: false })
  })
})
