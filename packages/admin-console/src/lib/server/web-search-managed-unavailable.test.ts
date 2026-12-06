import { describe, expect, mock, test } from "bun:test"
import { ApiError, handleError } from "./api-utils"

mock.module("#lib/server/web-threat-feeds/runtime.ts", () => ({
  threatFeedsLicensed: async () => true,
  threatFeedPackRef: async () => {
    throw new ApiError(503, "Web threat feed state is temporarily unavailable")
  },
}))

const { resolveManagedWebSearchPacks } = await import("./web-search-managed")

describe("agent bootstrap and config when threat feed state cannot be read", () => {
  test("refuse with 503 instead of sending a policy without the threat feed", async () => {
    const failure = await resolveManagedWebSearchPacks("11110000-0000-4000-8000-000000000001", true).then(
      () => null,
      (error: unknown) => error,
    )
    expect(failure).toBeInstanceOf(ApiError)
    const response = handleError(failure)
    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({
      error: { message: "Web threat feed state is temporarily unavailable" },
    })
  })
})
