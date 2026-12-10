import { describe, expect, it } from "bun:test"
import { parseHostMessage } from "../panel/protocol"
import { reduce, initialState, type ChatState } from "./store"
import { DeviceReportPanel, deviceReportStatus, deviceSourceLabel } from "./device-report"
import inventory from "../../../../packages/sdk/contract/v1/exchanges/listDeviceReports.inventory.json"
import community from "../../../../packages/sdk/contract/v1/exchanges/listDeviceReports.basic.json"

type RenderedNode = string | RenderedElement

interface RenderedElement {
  tag: string
  props: Readonly<Record<string, unknown>>
  children: RenderedNode[]
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null
}

function render(node: unknown): RenderedNode[] {
  if (typeof node === "string" || typeof node === "number") return [String(node)]
  if (Array.isArray(node)) return node.flatMap(render)
  if (!isRecord(node)) return []
  const props = isRecord(node.props) ? node.props : {}
  if (typeof node.type === "function") return render(Reflect.apply(node.type, undefined, [props]))
  if (typeof node.type !== "string") return []
  return [{ tag: node.type, props, children: render(props.children) }]
}

function elementsOf(nodes: RenderedNode[]): RenderedElement[] {
  return nodes.flatMap((node) => (typeof node === "string" ? [] : [node, ...elementsOf(node.children)]))
}

function textOf(nodes: RenderedNode[]): string {
  return nodes.map((node) => (typeof node === "string" ? node : textOf(node.children))).join("")
}

function slot(nodes: RenderedNode[], name: string): RenderedElement[] {
  return elementsOf(nodes).filter((element) => element.props["data-slot"] === name)
}

function deliver(state: ChatState, reports: unknown): ChatState {
  const message = parseHostMessage({ type: "device_reports.changed", reports })
  expect(message?.type).toBe("device_reports.changed")
  return message ? reduce(state, { kind: "host", message }) : state
}

const sentReport = inventory.response.body.data[0]
const formatTime = (millis: number) => new Date(millis).toISOString().slice(0, 16)

function panelFor(state: ChatState): RenderedNode[] {
  if (!state.deviceReport) throw new Error("the panel needs a device report")
  return render(DeviceReportPanel({ view: state.deviceReport, formatTime }))
}

describe("the device report in the chat panel", () => {
  it("is not shown for a Community engine, which sends no device reports", () => {
    expect(deliver(initialState, community.response.body.data).deviceReport).toBeUndefined()
  })

  it("shows when the device was scanned, whether the report was sent, and the products by name", () => {
    const state = deliver(initialState, inventory.response.body.data)
    const panel = panelFor(state)
    expect(textOf(elementsOf(panel).filter((element) => element.props.role === "status"))).toBe(
      "Sent to your Admin Console 2026-11-28T01:00",
    )
    expect(textOf(slot(panel, "device-report-scanned"))).toBe("Scanned 2026-11-28T01:00")
    expect(textOf(slot(panel, "device-report-sources"))).toBe("Command line tools")
    expect(textOf(slot(panel, "device-report-products"))).toBe("Ollama CLICommand line tools")
    expect(textOf(panel)).not.toContain("Ollama\u0000")
  })

  it("clears the report when the host sends none, as after switching account", () => {
    const shown = deliver(initialState, inventory.response.body.data)
    expect(deliver(shown, []).deviceReport).toBeUndefined()
  })

  it("names hostile product names as plain text without control characters", () => {
    const hostile = {
      ...sentReport,
      status: "refused",
      truncated: true,
      items: [
        {
          id: "x",
          name: '<img src=x onerror="alert(1)">\u001b[31mred\u0007',
          category: "local_model_server",
          details: [
            { name: "serves", value: "model\u001b]8;;https://x.example\u0007link" },
            { name: "sha256", value: "a".repeat(64) },
          ],
        },
      ],
    }
    const panel = panelFor(deliver(initialState, [hostile]))
    expect(elementsOf(panel).some((element) => element.tag === "img")).toBe(false)
    const text = textOf(panel)
    expect(text).toContain('<img src=x onerror="alert(1)">red')
    expect(text).toContain("Serves modellink")
    expect(text).toContain("Your Admin Console did not accept this report")
    expect(text).toContain("Shortened to fit the report size limit")
    expect(text).not.toContain("a".repeat(64))
    expect(text).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/)
  })

  it("labels sources and adds the sent time only to a sent report", () => {
    expect(deviceSourceLabel({ kind: "known", source: "browser_extension" })).toBe("Browser extensions")
    expect(deviceSourceLabel({ kind: "known", source: "mcp_server" })).toBe("MCP servers")
    expect(deviceSourceLabel({ kind: "known", source: "api_key" })).toBe("AI API keys")
    expect(deviceSourceLabel({ kind: "other", text: "new_source" })).toBe("new_source")
    const pending = deliver(initialState, [{ ...sentReport, status: "pending" }]).deviceReport
    expect(pending && deviceReportStatus(pending, formatTime)).toBe("Waiting to be sent to your Admin Console")
  })
})
