import { describe, expect, test } from "bun:test"
import { render } from "solid-js/web"
import { shadowAiReportView, type ShadowAiReportView } from "@ellmgate-ai/sdk/device-report-view"
import { dict as en } from "@/i18n/en"
import { DeviceReportPanel } from "./device-report-panel"
import { deviceReportSourceLabel, deviceReportStatusText, type DeviceReportKey } from "./device-report"

const t = (key: DeviceReportKey, params?: Record<string, string>) =>
  Object.entries(params ?? {}).reduce((text, [name, value]) => text.replace(`{{${name}}}`, value), en[key])

const formatTime = (millis: number) => new Date(millis).toISOString().slice(0, 16)

function engineReport(overrides: Record<string, unknown>) {
  return {
    kind: "shadow_ai_inventory",
    status: "sent",
    generatedAt: "2026-11-28T08:00:00.000Z",
    sentAt: "2026-11-28T08:01:00.000Z",
    truncated: false,
    items: [
      {
        id: "server.ollama.api",
        name: "Ollama server",
        category: "local_model_server",
        version: "0.12.6",
        details: [
          { name: "serves", value: "llama3.2:3b" },
          { name: "sha256", value: "a".repeat(64) },
        ],
      },
      { id: "cli.ollama.ollama", name: "Ollama CLI", category: "cli_tool" },
    ],
    ...overrides,
  }
}

function viewOf(overrides: Record<string, unknown> = {}): ShadowAiReportView {
  const view = shadowAiReportView([engineReport(overrides)])
  if (!view) throw new Error("the fixture must be a Shadow AI report")
  return view
}

function mount(view: ShadowAiReportView) {
  const host = document.createElement("div")
  document.body.appendChild(host)
  const dispose = render(() => <DeviceReportPanel view={view} t={t} formatTime={formatTime} />, host)
  const slot = (name: string) => host.querySelector(`[data-slot="${name}"]`)
  const cleanup = () => {
    dispose()
    host.remove()
  }
  return { host, slot, cleanup }
}

describe("DeviceReportPanel", () => {
  test("shows when the device was scanned, that the report was sent, and where tools were found", () => {
    const h = mount(viewOf())
    expect(h.slot("device-report-status")?.textContent).toBe("Sent to your Admin Console 2026-11-28T08:01")
    expect(h.slot("device-report-scanned")?.textContent).toBe("Scanned 2026-11-28T08:00")
    expect(h.slot("device-report-sources")?.textContent).toBe("Local model serversCommand line tools")
    expect(h.slot("device-report-truncated")).toBeNull()
    h.cleanup()
  })

  test("lists products and served models by name only", () => {
    const h = mount(viewOf())
    const products = [...h.host.querySelectorAll('[data-slot="device-report-product"]')].map((row) => row.textContent)
    expect(products).toEqual(["Ollama serverLocal model serversServes llama3.2:3b", "Ollama CLICommand line tools"])
    expect(h.host.textContent).not.toContain("0.12.6")
    expect(h.host.textContent).not.toContain("a".repeat(64))
    h.cleanup()
  })

  test("says when a report is waiting, refused or shortened", () => {
    const pending = mount(viewOf({ status: "pending" }))
    expect(pending.slot("device-report-status")?.textContent).toBe("Waiting to be sent to your Admin Console")
    pending.cleanup()
    const refused = mount(viewOf({ status: "refused", truncated: true }))
    expect(refused.slot("device-report-status")?.textContent).toBe("Your Admin Console did not accept this report")
    expect(refused.slot("device-report-truncated")?.textContent).toBe("Shortened to fit the report size limit")
    refused.cleanup()
  })

  test("renders hostile names as plain text, never as markup or control characters", () => {
    const h = mount(
      viewOf({
        items: [
          { id: "x", name: '<img src=x onerror="alert(1)">\u001b[31mred\u0007', category: "browser_extension" },
          { id: "y", name: "‮evil", category: "<b>source</b>" },
        ],
      }),
    )
    expect(h.host.querySelector("img")).toBeNull()
    expect(h.host.querySelector("b")).toBeNull()
    const text = h.host.textContent ?? ""
    expect(text).toContain('<img src=x onerror="alert(1)">red')
    expect(text).toContain("<b>source</b>")
    expect(text).not.toMatch(/[\u0000-\u001f\u007f-\u009f‮]/)
    h.cleanup()
  })

  test("says nothing was found when the report is empty", () => {
    const h = mount(viewOf({ items: [] }))
    expect(h.host.textContent).toContain("No AI tools found")
    expect(h.slot("device-report-sources")).toBeNull()
    h.cleanup()
  })
})

describe("device report text", () => {
  test("labels known sources from the locale and keeps other sources as sent", () => {
    expect(deviceReportSourceLabel({ kind: "known", source: "model_file" }, t)).toBe("Model files")
    expect(deviceReportSourceLabel({ kind: "known", source: "ai_agent" }, t)).toBe("AI agents")
    expect(deviceReportSourceLabel({ kind: "known", source: "agent_plugin" }, t)).toBe("Agent plugins")
    expect(deviceReportSourceLabel({ kind: "other", text: "new_source" }, t)).toBe("new_source")
  })

  test("adds the sent time only to a sent report", () => {
    expect(deviceReportStatusText(viewOf(), t, formatTime)).toBe("Sent to your Admin Console 2026-11-28T08:01")
    expect(deviceReportStatusText(viewOf({ status: "pending" }), t, formatTime)).toBe(
      "Waiting to be sent to your Admin Console",
    )
  })
})
