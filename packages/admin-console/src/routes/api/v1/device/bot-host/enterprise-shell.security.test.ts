import { beforeEach, describe, expect, it, mock } from "bun:test"
import { adminPrincipal } from "#lib/server/route-access.test-fixture.ts"
import { installConsoleRouteMocks } from "../../../../../../test/helpers/console-route-mocks"
import { sweepOutcomes, sweepRoutes, type SweptRoute } from "../../../../../../test/helpers/route-sweep"

mock.module("@vindcom/bot-console", () => {
  throw new Error("Cannot find package '@vindcom/bot-console'")
})

const { access } = installConsoleRouteMocks()

const deviceRoutes: SweptRoute[] = sweepRoutes("api/v1/device", (segment) => segment === "bot-host")

beforeEach(() => {
  access.signIn(adminPrincipal())
})

describe("console device bot host routes without the Enterprise bot console", () => {
  it("discovers the device bot host routes", () => {
    expect(deviceRoutes.map((route) => route.path)).toEqual([
      "/api/v1/device/bot-host/audit-events",
      "/api/v1/device/bot-host/delegations",
      "/api/v1/device/bot-host/identity-changes",
      "/api/v1/device/bot-host/key-rotations",
      "/api/v1/device/bot-host/lease",
      "/api/v1/device/bot-host/lease/renewals",
      "/api/v1/device/bot-host/revocations",
      "/api/v1/device/bot-host/turn-config",
    ])
  })

  it("answers 403 license_required on every handler and serves nothing", async () => {
    const outcomes = await sweepOutcomes(deviceRoutes, () => ({ body: "{}" }))
    expect(outcomes.length).toBe(9)
    expect(outcomes.filter((outcome) => outcome.status !== 403 || outcome.code !== "license_required")).toEqual([])
  })

  it("answers the same to a caller with no credential, so the shell reveals nothing about the caller", async () => {
    access.signOut()
    const outcomes = await sweepOutcomes(deviceRoutes, () => ({}))
    expect(outcomes.filter((outcome) => outcome.code !== "license_required")).toEqual([])
  })
})
