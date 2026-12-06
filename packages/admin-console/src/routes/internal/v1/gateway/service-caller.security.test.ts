import { describe, expect, it, mock } from "bun:test"
import * as actualEnv from "#runtime-env"
import * as actualDb from "#db"
import { requiresCsrfCheck } from "#lib/server/request-path.ts"
import {
  concretePathOf,
  isUnsafeMethod,
  sweepOutcomes,
  sweepRoutes,
  type SweptRoute,
} from "../../../../../test/helpers/route-sweep"

const SERVICE_TOKEN = "gateway-to-console-token-for-route-sweep"
const USER_ACCESS_TOKEN =
  "eyJhbGciOiJFZERTQSIsInR5cCI6ImF0K2p3dCJ9.eyJzdWIiOiJ1c2VyLTEiLCJ0aWQiOiJ0ZW5hbnQifQ.c2lnbmF0dXJl"
const touched: string[] = []

mock.module("#runtime-env", () => ({
  ...actualEnv,
  env: () => ({ GATEWAY_TO_CONSOLE_TOKEN: SERVICE_TOKEN }),
}))
mock.module("#db", () => ({
  ...actualDb,
  db: () => {
    touched.push("db")
    throw new Error("the database was reached before the caller was authenticated")
  },
}))

const routes: SweptRoute[] = sweepRoutes("internal/v1/gateway", () => true)

function refusedEndpoints(headers: Record<string, string>) {
  return sweepOutcomes(routes, () => ({ headers })).then((outcomes) =>
    outcomes.filter((outcome) => outcome.status !== 401),
  )
}

describe("console internal gateway routes refuse every caller but the gateway service", () => {
  it("discovers the internal gateway route handlers", () => {
    expect(routes.length).toBeGreaterThan(50)
    expect(routes.every((route) => route.methods.length > 0)).toBe(true)
  })

  it("answers 401 to a request with no credential before reading anything", async () => {
    touched.length = 0
    expect(await refusedEndpoints({})).toEqual([])
    expect(touched).toEqual([])
  })

  it("answers 401 to a user access token, which is the wrong caller type", async () => {
    touched.length = 0
    expect(await refusedEndpoints({ authorization: `Bearer ${USER_ACCESS_TOKEN}` })).toEqual([])
    expect(touched).toEqual([])
  })

  it("answers 401 to a near-miss service token", async () => {
    expect(await refusedEndpoints({ authorization: `Bearer ${SERVICE_TOKEN}x` })).toEqual([])
  })

  it("answers 401 to the service token under a scheme other than Bearer", async () => {
    expect(await refusedEndpoints({ authorization: `Basic ${SERVICE_TOKEN}` })).toEqual([])
  })

  it("requires a CSRF token on every unsafe method when a browser session cookie is present", () => {
    const unguarded = routes.flatMap((route) =>
      route.methods
        .filter(isUnsafeMethod)
        .filter((method) => !requiresCsrfCheck(concretePathOf(route), method))
        .map((method) => `${method} ${route.path}`),
    )
    expect(unguarded).toEqual([])
  })
})
