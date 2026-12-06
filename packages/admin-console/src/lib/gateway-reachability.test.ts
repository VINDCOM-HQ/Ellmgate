import { describe, expect, it } from "bun:test"
import {
  GATEWAY_READINESS_PATH,
  GATEWAY_SETUP_DOCS_URL,
  canSeeGatewayReadiness,
  fetchGatewayReachable,
  showGatewayUnreachableNotice,
} from "./gateway-reachability.ts"

const platformAdmin = { console_access: true, manage_platform: true }
const aiAdmin = { console_access: true, manage_ai: true }

describe("gateway reachability notice rules", () => {
  it("is shown only to manage_platform holders, and only when the probe failed", () => {
    expect(showGatewayUnreachableNotice(platformAdmin, false)).toBe(true)
    expect(showGatewayUnreachableNotice(platformAdmin, true)).toBe(false)
    expect(showGatewayUnreachableNotice(platformAdmin, null)).toBe(false)
    expect(showGatewayUnreachableNotice(aiAdmin, false)).toBe(false)
    expect(showGatewayUnreachableNotice({ manage_platform: true }, false)).toBe(false)
    expect(showGatewayUnreachableNotice(null, false)).toBe(false)
  })

  it("asks the server only for callers who may see the answer", () => {
    expect(canSeeGatewayReadiness(platformAdmin)).toBe(true)
    expect(canSeeGatewayReadiness(aiAdmin)).toBe(false)
    expect(canSeeGatewayReadiness(undefined)).toBe(false)
  })

  it("points at the public gateway setup guide", () => {
    expect(GATEWAY_SETUP_DOCS_URL).toBe("https://docs.ellmgate.ai/deploy/docker-compose/#7-start-the-gateway")
  })
})

describe("fetchGatewayReachable", () => {
  const reply = (status: number, body: unknown) => async (path: string) => {
    expect(path).toBe(GATEWAY_READINESS_PATH)
    return new Response(JSON.stringify(body), { status })
  }

  it("reads the boolean the console reports", async () => {
    expect(await fetchGatewayReachable(reply(200, { data: { reachable: false } }))).toBe(false)
    expect(await fetchGatewayReachable(reply(200, { data: { reachable: true } }))).toBe(true)
  })

  it("shows nothing when the answer is refused, malformed or never arrives", async () => {
    expect(await fetchGatewayReachable(reply(403, { error: { code: "forbidden" } }))).toBeNull()
    expect(await fetchGatewayReachable(reply(200, { data: { reachable: "no" } }))).toBeNull()
    expect(await fetchGatewayReachable(reply(200, { data: { reachable: false, url: "http://gw" } }))).toBeNull()
    expect(
      await fetchGatewayReachable(async () => {
        throw new TypeError("offline")
      }),
    ).toBeNull()
  })
})
