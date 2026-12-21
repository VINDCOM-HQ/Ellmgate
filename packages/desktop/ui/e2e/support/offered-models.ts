import type { Page, Route } from "@playwright/test"
import type { ModelInfo, ProviderList } from "@ellmgate-ai/sdk"
import { TEST_LIMITS, TEST_MODELS, TEST_PROVIDER, type TestModel } from "./test-models"

const PROVIDERS_PATH = "/api/v1/providers"

const TEXT_ONLY = { text: true, audio: false, image: false, video: false, pdf: false }

function offeredModel(entry: TestModel): ModelInfo {
  return {
    id: entry.id,
    providerId: TEST_PROVIDER.id,
    api: { id: entry.id, url: "", package: "" },
    name: entry.name,
    capabilities: {
      temperature: false,
      reasoning: false,
      attachments: false,
      toolCalls: true,
      input: TEXT_ONLY,
      output: TEXT_ONLY,
      interleavedReasoning: false,
    },
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    limits: { ...TEST_LIMITS },
    status: "active",
    headers: {},
    releaseDate: "",
    variants: [...entry.variants],
  }
}

export function offeredProviderList(): ProviderList {
  return {
    data: [
      {
        id: TEST_PROVIDER.id,
        name: TEST_PROVIDER.name,
        source: "configuration",
        envVars: [],
        models: TEST_MODELS.map(offeredModel),
        defaultModelId: TEST_MODELS[0]?.id ?? "",
      },
    ],
  }
}

const isProviderListing = (url: URL) => url.pathname.endsWith(PROVIDERS_PATH)

export async function offerTestModels(page: Page, models = offeredProviderList()): Promise<void> {
  const body = JSON.stringify(models)
  await page.route(isProviderListing, async (route: Route) => {
    if (route.request().method() !== "GET") return route.fallback()
    return route.fulfill({ status: 200, contentType: "application/json", body })
  })
}
