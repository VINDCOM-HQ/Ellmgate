import { describe, expect, it } from "bun:test"
import { MemoryConfig } from "@vindcom/platform-core/schemas/memory-config"
import {
  INITIAL_FORM,
  OWN_MODEL_KEY,
  RETENTION_ERROR,
  SETTING_COPY,
  THRESHOLD_ERROR,
  buildRequest,
  buildUpdate,
  formErrors,
  gatewayRetentionConfirmationMessage,
  needsGatewayRetentionConfirmation,
  formFromSettings,
  isFormValid,
  modelFromKey,
  modelKey,
  modelOptions,
} from "./context-sessions-form"
import { isSingleSentence } from "#lib/components/settings/setting-row.ts"

describe("context and sessions form", () => {
  it("starts from the defaults: auto-compaction and pruning on, everything else blank", () => {
    expect(INITIAL_FORM).toEqual({
      autoCompaction: true,
      outputPruning: true,
      thresholdInput: "",
      modelKey: OWN_MODEL_KEY,
      localRetentionInput: "",
      gatewayRetentionInput: "",
    })
  })

  it("round trips saved settings through the form into an update", () => {
    const settings: MemoryConfig.Settings = {
      ...MemoryConfig.DEFAULTS,
      autoCompaction: false,
      compactionThresholdPercent: 70,
      compactionModel: { providerId: "anthropic", modelId: "claude-haiku-4-5" },
      localSessionRetentionDays: 30,
      gatewaySessionRetentionDays: 365,
    }
    expect(buildUpdate(formFromSettings(settings))).toEqual({
      autoCompaction: false,
      outputPruning: true,
      compactionThresholdPercent: 70,
      compactionModel: { providerId: "anthropic", modelId: "claude-haiku-4-5" },
      localSessionRetentionDays: 30,
      gatewaySessionRetentionDays: 365,
    })
  })

  it("sends blank fields as null", () => {
    expect(buildUpdate({ ...INITIAL_FORM, thresholdInput: "  " })).toMatchObject({
      compactionThresholdPercent: null,
      compactionModel: null,
      localSessionRetentionDays: null,
      gatewaySessionRetentionDays: null,
    })
  })

  it.each(["49", "96", "80.5", "-60", "abc", "1e2"])("rejects the threshold %p", (thresholdInput) => {
    const form = { ...INITIAL_FORM, thresholdInput }
    expect(formErrors(form).threshold).toBe(THRESHOLD_ERROR)
    expect(isFormValid(form)).toBe(false)
  })

  it.each(["0", "3651", "7.5", "x"])("rejects the retention %p", (input) => {
    expect(formErrors({ ...INITIAL_FORM, localRetentionInput: input }).localRetention).toBe(RETENTION_ERROR)
    expect(formErrors({ ...INITIAL_FORM, gatewayRetentionInput: input }).gatewayRetention).toBe(RETENTION_ERROR)
  })

  it("accepts the range edges", () => {
    expect(
      isFormValid({ ...INITIAL_FORM, thresholdInput: "50", localRetentionInput: "1", gatewayRetentionInput: "3650" }),
    ).toBe(true)
    expect(isFormValid({ ...INITIAL_FORM, thresholdInput: "95" })).toBe(true)
  })

  it("encodes a model choice so provider and model ids survive", () => {
    const model = { providerId: "amazon-bedrock", modelId: "anthropic.claude-haiku:1/0" }
    expect(modelFromKey(modelKey(model))).toEqual(model)
    expect(modelFromKey(OWN_MODEL_KEY)).toBeNull()
  })

  it("offers the conversation's own model first and only enabled language models", () => {
    const options = modelOptions(
      [
        { providerId: "openai", modelId: "gpt-5", enabled: true, modelType: "llm" },
        { providerId: "anthropic", modelId: "claude-haiku-4-5", enabled: true },
        { providerId: "openai", modelId: "old", enabled: false, modelType: "llm" },
        { providerId: "openai", modelId: "text-embedding-3", enabled: true, modelType: "embedding" },
      ],
      null,
    )
    expect(options.map((option) => option.label)).toEqual([
      "The conversation's own model",
      "anthropic / claude-haiku-4-5",
      "openai / gpt-5",
    ])
  })

  it("keeps a saved model that is no longer enabled visible so the admin can see why saving fails", () => {
    const options = modelOptions([], { providerId: "openai", modelId: "old" })
    expect(options.at(-1)?.label).toBe("openai / old (no longer enabled)")
  })

  it("labels where each setting applies", () => {
    expect(SETTING_COPY.autoCompaction.appliesTo).toBe("All apps")
    expect(SETTING_COPY.compactionThresholdPercent.appliesTo).toBe("All apps")
    expect(SETTING_COPY.compactionModel.appliesTo).toBe("All apps")
    expect(SETTING_COPY.outputPruning.appliesTo).toBe("Desktop, terminal, VS Code")
    expect(SETTING_COPY.localSessionRetentionDays.appliesTo).toBe("Desktop, terminal, VS Code")
    expect(SETTING_COPY.gatewaySessionRetentionDays.appliesTo).toBe("Web app")
  })

  it("writes help text without em or en dashes", () => {
    for (const copy of Object.values(SETTING_COPY)) {
      expect(copy.help).not.toMatch(/[–—]/)
      expect(copy.label).not.toMatch(/[–—]/)
      for (const line of copy.details) expect(line).not.toMatch(/[–—]/)
    }
  })

  it("keeps each setting's help to one sentence and moves the rest behind Learn more", () => {
    for (const copy of Object.values(SETTING_COPY)) {
      expect(isSingleSentence(copy.help)).toBe(true)
      expect(copy.details.length).toBeGreaterThan(0)
    }
  })

  it("keeps the privacy and retention warnings in view", () => {
    expect(SETTING_COPY.compactionModel.help).toContain("conversation content is sent to this model's provider")
    expect(SETTING_COPY.autoCompaction.help).toContain("in the web app the earlier messages are not kept")
    expect(SETTING_COPY.gatewaySessionRetentionDays.help).toContain("including their shared links")
  })

  it("states the allowed ranges from the schema", () => {
    expect(SETTING_COPY.compactionThresholdPercent.details).toContain(
      `Enter ${MemoryConfig.THRESHOLD_PERCENT_MIN} to ${MemoryConfig.THRESHOLD_PERCENT_MAX}.`,
    )
    expect(SETTING_COPY.localSessionRetentionDays.details.join(" ")).toContain(
      `${MemoryConfig.RETENTION_DAYS_MIN} to ${MemoryConfig.RETENTION_DAYS_MAX} days`,
    )
  })
})

describe("web app conversation deletion confirmation", () => {
  const withRetention = (input: string) => ({ ...INITIAL_FORM, gatewayRetentionInput: input })

  it("asks for confirmation when turning deletion on or shortening it", () => {
    expect(needsGatewayRetentionConfirmation(null, withRetention("30"))).toBe(true)
    expect(needsGatewayRetentionConfirmation(90, withRetention("30"))).toBe(true)
  })

  it("does not ask when keeping, lengthening, clearing or entering an invalid value", () => {
    expect(needsGatewayRetentionConfirmation(30, withRetention("30"))).toBe(false)
    expect(needsGatewayRetentionConfirmation(30, withRetention("90"))).toBe(false)
    expect(needsGatewayRetentionConfirmation(30, withRetention(""))).toBe(false)
    expect(needsGatewayRetentionConfirmation(null, withRetention("abc"))).toBe(false)
  })

  it("explains who loses what and how soon", () => {
    const message = gatewayRetentionConfirmationMessage(30)
    expect(message).toContain("not been used for 30 days")
    expect(message).toContain("deleted for everyone")
    expect(message).toContain("within about an hour")
    expect(gatewayRetentionConfirmationMessage(1)).toContain("for 1 day ")
  })

  it("sends the confirmation flag only once confirmed", () => {
    expect(buildRequest(withRetention("30"), false)).not.toHaveProperty("confirmGatewayRetention")
    expect(buildRequest(withRetention("30"), true)).toMatchObject({
      gatewaySessionRetentionDays: 30,
      confirmGatewayRetention: true,
    })
  })
})
