import { describe, expect, it } from "bun:test"
import { License } from "@vindcom/platform-core/schemas/license"
import { ApiError } from "#lib/server/api-utils.ts"
import { assertModelWriteAllowed } from "#lib/server/license-models-guard.ts"

function communityContext() {
  return { features: License.DEFAULT_FEATURES.community }
}

function enterpriseContext() {
  return { features: License.DEFAULT_FEATURES.enterprise }
}

const basicParams = {
  enabled: true,
  providerConfig: {},
  pricing: null,
  modelOptions: { isSmallModel: true },
  isUpdate: false,
}

describe("assertModelWriteAllowed", () => {
  it("allows community to enable models without a count cap", async () => {
    await expect(
      assertModelWriteAllowed(communityContext(), "00000000-0000-4000-8000-000000000001", basicParams),
    ).resolves.toBeUndefined()
  })

  it("lets community set per-model pricing", async () => {
    await expect(
      assertModelWriteAllowed(communityContext(), "00000000-0000-4000-8000-000000000001", {
        ...basicParams,
        pricing: { input: 1, output: 2 },
      }),
    ).resolves.toBeUndefined()
  })

  it("still blocks community advanced model options, with or without pricing", async () => {
    for (const pricing of [null, { input: 1, output: 2 }]) {
      const attempt = assertModelWriteAllowed(communityContext(), "00000000-0000-4000-8000-000000000001", {
        ...basicParams,
        pricing,
        modelOptions: { isSmallModel: true, temperature: 0.2 },
      })
      await expect(attempt).rejects.toBeInstanceOf(ApiError)
      await expect(attempt).rejects.toMatchObject({ status: 403, message: expect.stringContaining("Enterprise") })
    }
  })

  it("allows enterprise advanced model configuration", async () => {
    await expect(
      assertModelWriteAllowed(enterpriseContext(), "00000000-0000-4000-8000-000000000001", {
        ...basicParams,
        pricing: { input: 1, output: 2 },
        modelOptions: { isSmallModel: true, temperature: 0.2 },
      }),
    ).resolves.toBeUndefined()
  })
})
