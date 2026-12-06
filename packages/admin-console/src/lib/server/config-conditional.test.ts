import { describe, expect, test } from "bun:test"
import { configHeadResponse, notModified } from "./config-conditional"

const ETAG = '"config-etag-1"'

function request(ifNoneMatch?: string): Request {
  const headers = ifNoneMatch ? { "If-None-Match": ifNoneMatch } : undefined
  return new Request("http://admin.test/api/v1/device/config", { method: "HEAD", headers })
}

describe("agent config conditional responses", () => {
  test("a 304 carries the ETag the client matched and no body", async () => {
    const response = notModified(ETAG)
    expect(response.status).toBe(304)
    expect(response.headers.get("etag")).toBe(ETAG)
    expect(await response.text()).toBe("")
  })

  test("HEAD with a matching validator is a 304 that still names the ETag", () => {
    const response = configHeadResponse(request(ETAG), ETAG)
    expect(response.status).toBe(304)
    expect(response.headers.get("etag")).toBe(ETAG)
  })

  test("HEAD with a stale or missing validator is a 200 with the current ETag", () => {
    for (const sent of ['"stale"', undefined]) {
      const response = configHeadResponse(request(sent), ETAG)
      expect(response.status).toBe(200)
      expect(response.headers.get("etag")).toBe(ETAG)
    }
  })

  test("HEAD with a weak or listed validator naming the current ETag is a 304", () => {
    for (const sent of [`W/${ETAG}`, `"stale", ${ETAG}`, "*"]) {
      expect(configHeadResponse(request(sent), ETAG).status).toBe(304)
    }
  })

  test("HEAD with a malformed validator is a 200, so the client reads the current config", () => {
    expect(configHeadResponse(request("config-etag-1"), ETAG).status).toBe(200)
  })
})
