import { describe, expect, it } from "bun:test"
import { bootstrapAudienceOf, bootstrapAudienceOfRequest } from "./bootstrap-audience"

const WEBUI_LABEL = "webui/2026.11.0; api=1; rev=3"
const TUI_LABEL = "tui/2026.11.0; api=1; rev=3"

describe("bootstrapAudienceOf", () => {
  it("treats the Community WebUI client id as the WebUI whatever the label says", () => {
    expect(bootstrapAudienceOf({ clientId: "ellmgate-webui", clientLabel: TUI_LABEL, enterpriseWebuiClientId: null })).toBe(
      "webui",
    )
    expect(bootstrapAudienceOf({ clientId: "ellmgate-webui", clientLabel: null, enterpriseWebuiClientId: null })).toBe(
      "webui",
    )
  })

  it("treats the configured Enterprise WebUI client id as the WebUI", () => {
    expect(bootstrapAudienceOf({ clientId: "corp-webui", clientLabel: null, enterpriseWebuiClientId: "corp-webui" })).toBe(
      "webui",
    )
  })

  it("lets the client label ask for less but never more", () => {
    expect(bootstrapAudienceOf({ clientId: "ellmgate-tui", clientLabel: WEBUI_LABEL, enterpriseWebuiClientId: null })).toBe(
      "webui",
    )
    expect(bootstrapAudienceOf({ clientId: "ellmgate-webui", clientLabel: "engine/1.0", enterpriseWebuiClientId: null })).toBe(
      "webui",
    )
  })

  it("serves the full agent config to native clients", () => {
    for (const clientId of ["ellmgate-tui", "ellmgate-desktop", "ellmgate-vscode", "agent-app", undefined]) {
      expect(bootstrapAudienceOf({ clientId, clientLabel: TUI_LABEL, enterpriseWebuiClientId: "corp-webui" })).toBe("agent")
      expect(bootstrapAudienceOf({ clientId, clientLabel: null, enterpriseWebuiClientId: null })).toBe("agent")
    }
  })

  it("does not match an empty Enterprise WebUI client id", () => {
    expect(bootstrapAudienceOf({ clientId: "", clientLabel: null, enterpriseWebuiClientId: "" })).toBe("agent")
  })

  it("reads the label from the house client header", () => {
    const request = new Request("https://console.corp.example/api/v1/device/bootstrap", {
      method: "POST",
      headers: { "x-ellmgate-client": WEBUI_LABEL },
    })
    expect(bootstrapAudienceOfRequest(request, "ellmgate-tui", null)).toBe("webui")
    expect(bootstrapAudienceOfRequest(new Request(request.url, { method: "POST" }), "ellmgate-tui", null)).toBe("agent")
  })
})
