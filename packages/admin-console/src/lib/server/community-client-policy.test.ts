import { describe, expect, it } from "bun:test"
import { allowsCommunityGrant, isCommunityClient } from "./community-client-policy"

const DEVICE_CODE = "urn:ietf:params:oauth:grant-type:device_code"
const APP_CLIENTS = ["ellmgate-webui", "ellmgate-tui", "ellmgate-desktop", "ellmgate-vscode"]

describe("Community client grant binding", () => {
  it("lets every first-party app use only the authorization code from the challenge endpoint and its refresh token", () => {
    for (const clientId of APP_CLIENTS) {
      expect(isCommunityClient(clientId)).toBe(true)
      expect(allowsCommunityGrant(clientId, "authorization_code")).toBe(true)
      expect(allowsCommunityGrant(clientId, "refresh_token")).toBe(true)
      expect(allowsCommunityGrant(clientId, DEVICE_CODE)).toBe(false)
      expect(allowsCommunityGrant(clientId, "password")).toBe(false)
      expect(allowsCommunityGrant(clientId, "client_credentials")).toBe(false)
    }
  })

  it("refuses unknown clients, the console's own clients and prototype names", () => {
    for (const clientId of ["ellmgate-console", "ellmgate-console-chat", "other", "", "__proto__", "constructor"]) {
      expect(isCommunityClient(clientId)).toBe(false)
      for (const grant of ["authorization_code", "refresh_token", DEVICE_CODE, "password"]) {
        expect(allowsCommunityGrant(clientId, grant)).toBe(false)
      }
    }
  })
})
