import { beforeEach, describe, expect, mock, test } from "bun:test"
import * as actualEnv from "#runtime-env"

const state = {
  rows: [] as { idpUserId: string }[],
  updates: [] as Record<string, unknown>[],
}

mock.module("#runtime-env", () => ({ ...actualEnv, env: () => ({}) }))
mock.module("#db", () => ({
  db: () => ({
    select: () => ({ from: () => ({ where: () => ({ limit: async () => state.rows }) }) }),
    update: () => ({
      set: (values: Record<string, unknown>) => {
        state.updates.push(values)
        return { where: async () => undefined }
      },
    }),
  }),
  withTenantDbTransaction: async () => undefined,
}))

const { revokeIntegrationKeyActingUser } = await import("./integration-access-key")

beforeEach(() => {
  state.rows = []
  state.updates = []
})

describe("revokeIntegrationKeyActingUser", () => {
  test("disabling an integration service account bumps its credential version and epoch in the same update", async () => {
    state.rows = [{ idpUserId: "integration:key-1" }]
    await revokeIntegrationKeyActingUser("55550000-0000-4000-8000-000000000005")
    expect(state.updates).toHaveLength(1)
    expect(state.updates[0]?.enabled).toBe(false)
    expect("credentialVersion" in (state.updates[0] ?? {})).toBe(true)
    expect("tokensValidAfter" in (state.updates[0] ?? {})).toBe(true)
  })

  test("a human acting user is never disabled here", async () => {
    state.rows = [{ idpUserId: "idp-subject" }]
    await revokeIntegrationKeyActingUser("55550000-0000-4000-8000-000000000005")
    expect(state.updates).toEqual([])
  })
})
