import { describe, expect, it, mock } from "bun:test"
import * as actualDb from "#db"
import * as actualRateLimits from "#lib/server/enrollment/rate-limits.ts"
import { startsWithAToL, sweepOutcomes, sweepRoutes, type SweptRoute } from "../../../../test/helpers/route-sweep"

const ENTERPRISE_WRAPPED = "/api/v1/device/bot-host/"
const ORIGIN_GUARDED: ReadonlySet<string> = new Set([
  "DELETE /api/v1/browser-sessions/current",
  "POST /api/v1/browser-sessions/current/refreshes",
])
const PRE_SIGN_IN: ReadonlySet<string> = new Set([
  "POST /api/v1/browser-sessions",
  "GET /api/v1/device/sign-in-settings",
  "POST /api/v1/device/enrollments",
  "POST /api/v1/device/machine-attestations",
  "POST /api/v1/device/user-keys",
])

mock.module("#db", () => ({
  ...actualDb,
  db: () => {
    throw new Error("the database was reached before the caller was authenticated")
  },
  withTenantDbTransaction: () => {
    throw new Error("the database was reached before the caller was authenticated")
  },
}))
mock.module("#lib/server/enrollment/rate-limits.ts", () => ({
  ...actualRateLimits,
  allowEnrollmentRequest: async () => true,
}))

const routes: SweptRoute[] = sweepRoutes("api/v1", startsWithAToL).filter(
  (route) => !route.path.startsWith(ENTERPRISE_WRAPPED),
)

describe("console API routes a to l without a credential", () => {
  it("discovers the route handlers", () => {
    expect(routes.length).toBeGreaterThan(100)
  })

  it("answers 401 on every handler that does not first check a signed enrolment body", async () => {
    const outcomes = await sweepOutcomes(routes, () => ({}))
    const refused = outcomes.filter(
      (outcome) => !PRE_SIGN_IN.has(outcome.endpoint) && !ORIGIN_GUARDED.has(outcome.endpoint),
    )
    expect(refused.filter((outcome) => outcome.status !== 401)).toEqual([])
    expect(refused.length).toBeGreaterThan(150)
  })

  it("answers 401 to a malformed bearer on every handler that does not first check a signed enrolment body", async () => {
    const outcomes = await sweepOutcomes(routes, () => ({ headers: { authorization: "Bearer not-a-token" } }))
    const refused = outcomes.filter(
      (outcome) => !PRE_SIGN_IN.has(outcome.endpoint) && !ORIGIN_GUARDED.has(outcome.endpoint),
    )
    expect(refused.filter((outcome) => outcome.status !== 401)).toEqual([])
  })

  it("refuses an empty body with 400 before anything else on the pre-sign-in and enrolment proof routes", async () => {
    const outcomes = await sweepOutcomes(routes, () => ({}))
    const preSignIn = outcomes.filter((outcome) => PRE_SIGN_IN.has(outcome.endpoint))
    expect(preSignIn.map((outcome) => outcome.endpoint).sort()).toEqual([...PRE_SIGN_IN].sort())
    expect(preSignIn.filter((outcome) => outcome.status !== 400)).toEqual([])
  })

  it("refuses sign-out and refresh from a request without an allowed Origin with 403 before reading any session", async () => {
    const outcomes = await sweepOutcomes(routes, () => ({}))
    const guarded = outcomes.filter((outcome) => ORIGIN_GUARDED.has(outcome.endpoint))
    expect(guarded.map((outcome) => outcome.endpoint).sort()).toEqual([...ORIGIN_GUARDED].sort())
    expect(guarded.filter((outcome) => outcome.status !== 403)).toEqual([])
  })
})
