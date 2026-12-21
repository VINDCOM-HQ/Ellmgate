import { describe, it, expect } from "bun:test"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { isGatewaySupportedProvider } from "@vindcom/platform-core/security/gateway-providers"
import {
  SUPPORTED_PROVIDERS,
  buildModelsByProvider,
  providerLabel,
  providerIconUrl,
  providerInitial,
  providerAccent,
  MODEL_AUTH_TYPE_OPTIONS,
  DEFAULT_FORM,
  buildPricingOverride,
  cataloguePricingStateFrom,
  overrideFieldsFrom,
  pricingSummary,
  capabilityFieldsFrom,
  capabilityOptions,
} from "./models-form-utils"

describe("providerLabel", () => {
  it("resolves known provider ids to their display label", () => {
    expect(providerLabel("openai")).toBe("OpenAI")
    expect(providerLabel("anthropic")).toBe("Anthropic (Claude)")
  })

  it("falls back to the raw id for unknown providers", () => {
    expect(providerLabel("acme-custom")).toBe("acme-custom")
  })

  it("labels Fireworks AI as a first-class provider", () => {
    expect(providerLabel("fireworks-ai")).toBe("Fireworks AI")
  })
})

describe("SUPPORTED_PROVIDERS", () => {
  it("offers only provider ids the gateway can route", () => {
    const unroutable = SUPPORTED_PROVIDERS.filter((provider) => !isGatewaySupportedProvider(provider.id))
    expect(unroutable).toEqual([])
  })

  it("offers the gateway's Cerebras and Vercel AI Gateway providers", () => {
    const ids = SUPPORTED_PROVIDERS.map((provider) => provider.id)
    for (const id of ["cerebras", "vercel"]) expect(ids).toContain(id)
  })

  it("leaves openai-compatible to the Custom choice, so it is not listed twice", () => {
    expect(SUPPORTED_PROVIDERS.map((provider) => provider.id)).not.toContain("openai-compatible")
  })

  it("uses the models.dev id for Fireworks so catalog browsing resolves", () => {
    expect(SUPPORTED_PROVIDERS.some((provider) => provider.id === "fireworks-ai")).toBe(true)
  })
})

describe("providerIconUrl", () => {
  it("returns an asset path for providers that ship an icon", () => {
    expect(providerIconUrl("openai")).toBe("/assets/providers/openai.svg")
    expect(providerIconUrl("xai")).toBe("/assets/providers/xai.svg")
  })

  it("returns null for providers without an icon", () => {
    expect(providerIconUrl("acme-custom")).toBeNull()
  })

  it("has a logo file for every supported provider", () => {
    const staticRoot = join(import.meta.dir, "..", "..", "..", "static")
    const missing = SUPPORTED_PROVIDERS.filter((provider) => {
      const url = providerIconUrl(provider.id)
      return url === null || !existsSync(join(staticRoot, url))
    }).map((provider) => provider.id)
    expect(missing).toEqual([])
  })
})

describe("providerInitial", () => {
  it("uses the first letter of the provider label", () => {
    expect(providerInitial("fireworks-ai")).toBe("F")
    expect(providerInitial("acme-custom")).toBe("A")
  })
})

describe("buildModelsByProvider", () => {
  it("returns an empty array for no models", () => {
    expect(buildModelsByProvider([])).toEqual([])
  })

  it("counts models per provider and enriches with label, accent, and icon", () => {
    const result = buildModelsByProvider([
      { providerId: "openai" },
      { providerId: "openai" },
      { providerId: "anthropic" },
    ])

    expect(result).toHaveLength(2)
    expect(result[0]).toEqual({
      id: "openai",
      label: "OpenAI",
      count: 2,
      accent: providerAccent("openai"),
      iconUrl: "/assets/providers/openai.svg",
      percent: 100,
    })
    expect(result[1].count).toBe(1)
    expect(result[1].percent).toBe(50)
  })

  it("sorts by count descending, then label ascending on ties", () => {
    const result = buildModelsByProvider([{ providerId: "xai" }, { providerId: "openai" }, { providerId: "anthropic" }])

    expect(result.map((entry) => entry.id)).toEqual(["anthropic", "openai", "xai"])
  })

  it("scales percent against the largest provider", () => {
    const result = buildModelsByProvider([
      { providerId: "openai" },
      { providerId: "openai" },
      { providerId: "openai" },
      { providerId: "anthropic" },
    ])

    expect(result[0].percent).toBe(100)
    expect(result[1].percent).toBeCloseTo(33.333, 2)
  })

  it("ignores models with a missing provider id", () => {
    const result = buildModelsByProvider([{ providerId: "openai" }, { providerId: "" }])

    expect(result).toHaveLength(1)
    expect(result[0].id).toBe("openai")
  })
})

describe("model authentication types", () => {
  it("offers only API key sign-in", () => {
    expect(MODEL_AUTH_TYPE_OPTIONS.map((option) => option.value)).toEqual(["api_key"])
    expect(MODEL_AUTH_TYPE_OPTIONS.some((option) => /oauth|pro\/max|claude/i.test(option.label))).toBe(false)
  })

  it("defaults to an API key", () => {
    expect(DEFAULT_FORM.authType).toBe("api_key")
  })
})

describe("buildPricingOverride", () => {
  const fields = {
    pricingOverride: true,
    pricingInput: "3",
    pricingOutput: "15",
    pricingCacheRead: "",
    pricingCacheWrite: "",
  }

  it("sends no override when the box is unticked", () => {
    expect(buildPricingOverride({ ...fields, pricingOverride: false })).toEqual({ ok: true, pricing: null })
  })

  it("omits blank cache rates instead of sending zero", () => {
    const result = buildPricingOverride(fields)
    expect(result).toEqual({ ok: true, pricing: { inputPerMillion: 3, outputPerMillion: 15 } })
    expect(result.ok && result.pricing && "cacheReadPerMillion" in result.pricing).toBe(false)
  })

  it("keeps an explicit zero, so an admin can mark a model free", () => {
    expect(
      buildPricingOverride({
        ...fields,
        pricingInput: "0",
        pricingOutput: " 0 ",
        pricingCacheRead: "0",
        pricingCacheWrite: "0.0",
      }),
    ).toEqual({
      ok: true,
      pricing: { inputPerMillion: 0, outputPerMillion: 0, cacheReadPerMillion: 0, cacheWritePerMillion: 0 },
    })
  })

  it("refuses a blank input or output rate rather than saving zero", () => {
    expect(buildPricingOverride({ ...fields, pricingInput: "" }).ok).toBe(false)
    expect(buildPricingOverride({ ...fields, pricingOutput: "  " }).ok).toBe(false)
  })

  it("refuses negative or non-numeric rates", () => {
    expect(buildPricingOverride({ ...fields, pricingCacheRead: "-1" }).ok).toBe(false)
    expect(buildPricingOverride({ ...fields, pricingInput: "abc" }).ok).toBe(false)
    expect(buildPricingOverride({ ...fields, pricingOutput: "Infinity" }).ok).toBe(false)
  })
})

describe("overrideFieldsFrom", () => {
  it("fills the inputs from rates and leaves missing cache rates blank", () => {
    expect(overrideFieldsFrom({ inputPerMillion: 3, outputPerMillion: 15, cacheReadPerMillion: 0.3 })).toEqual({
      pricingInput: "3",
      pricingOutput: "15",
      pricingCacheRead: "0.3",
      pricingCacheWrite: "",
    })
    expect(overrideFieldsFrom(null)).toEqual({
      pricingInput: "",
      pricingOutput: "",
      pricingCacheRead: "",
      pricingCacheWrite: "",
    })
  })
})

describe("pricingSummary", () => {
  const rates = { inputPerMillion: 3, outputPerMillion: 15, cacheReadPerMillion: 0.3, cacheWritePerMillion: 3 }

  it("tags catalogue, override and unpriced effective pricing", () => {
    expect(pricingSummary({ source: "models_dev", rates })).toEqual({ text: "$3 / $15", label: "catalogue" })
    expect(pricingSummary({ source: "known_embedding", rates })).toEqual({ text: "$3 / $15", label: "catalogue" })
    expect(pricingSummary({ source: "admin_override", rates })).toEqual({ text: "$3 / $15", label: "override" })
    expect(pricingSummary({ source: "none", rates: null })).toEqual({ text: "—", label: "unpriced" })
    expect(pricingSummary(undefined)).toEqual({ text: "—", label: "unpriced" })
  })
})

describe("cataloguePricingStateFrom", () => {
  const rates = { inputPerMillion: 3, outputPerMillion: 15, cacheReadPerMillion: 0.3, cacheWritePerMillion: 3 }

  it("reads a priced resolution", () => {
    expect(
      cataloguePricingStateFrom(200, {
        data: { providerId: "anthropic", modelId: "claude-x", source: "models_dev", rates },
      }),
    ).toEqual({ status: "priced", source: "models_dev", rates })
  })

  it("classifies refusals by status and code, never by message", () => {
    expect(cataloguePricingStateFrom(404, { error: { code: "not_found", message: "x" } })).toEqual({
      status: "unpriced",
    })
    expect(
      cataloguePricingStateFrom(503, { error: { code: "model_catalog_not_loaded", message: "not_found" } }),
    ).toEqual({ status: "not_loaded" })
    expect(cataloguePricingStateFrom(500, { error: { code: "internal_error", message: "x" } })).toEqual({
      status: "error",
    })
    expect(cataloguePricingStateFrom(200, { data: { source: "price_per_token", rates } })).toEqual({
      status: "error",
    })
  })
})

describe("model capability fields", () => {
  it("starts a new model on the model id rule and the catalogue's accepted inputs", () => {
    expect(DEFAULT_FORM.reasoning).toBe("auto")
    expect(DEFAULT_FORM.inputModalitiesOverride).toBe(false)
    expect(capabilityOptions(DEFAULT_FORM)).toEqual({})
  })

  it("writes the reasoning flag only when the admin decides it", () => {
    expect(capabilityOptions({ ...DEFAULT_FORM, reasoning: "on" })).toEqual({ reasoning: true })
    expect(capabilityOptions({ ...DEFAULT_FORM, reasoning: "off" })).toEqual({ reasoning: false })
    expect(capabilityOptions({ ...DEFAULT_FORM, reasoning: "auto" })).toEqual({})
  })

  it("writes the input modalities override in the fixed order, always keeping text", () => {
    expect(
      capabilityOptions({ ...DEFAULT_FORM, inputModalitiesOverride: true, inputModalities: ["pdf", "image"] }),
    ).toEqual({ inputModalities: ["text", "image", "pdf"] })
    expect(capabilityOptions({ ...DEFAULT_FORM, inputModalitiesOverride: false, inputModalities: ["image"] })).toEqual(
      {},
    )
  })

  it("reads stored flags back, and prefills the inputs from the catalogue when there is no override", () => {
    expect(capabilityFieldsFrom({ reasoning: false, inputModalities: ["text", "pdf"] }, ["text", "image"])).toEqual({
      reasoning: "off",
      inputModalitiesOverride: true,
      inputModalities: ["text", "pdf"],
    })
    expect(capabilityFieldsFrom({ reasoning: true }, ["text", "image"])).toEqual({
      reasoning: "on",
      inputModalitiesOverride: false,
      inputModalities: ["text", "image"],
    })
    expect(capabilityFieldsFrom({}, [])).toEqual({
      reasoning: "auto",
      inputModalitiesOverride: false,
      inputModalities: ["text"],
    })
  })
})
