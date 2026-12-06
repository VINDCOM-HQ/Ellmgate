import { describe, expect, test } from "bun:test"
import { bearerFor } from "./bearer"

describe("bearerFor", () => {
  test("always presents the access token, never the ID token", () => {
    expect(bearerFor({ accessToken: "access", idToken: "identity" } as { accessToken: string })).toBe("access")
  })
})
