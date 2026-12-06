import { describe, expect, it } from "bun:test"
import {
  integrationFleetTypeLabel,
  sessionSourceBadgeVariant,
  sessionSourceLabel,
  sessionSourceTypesFromAggregate,
  sessionSourceTypesFromObservability,
} from "./session-source-type"

describe("sessionSourceTypesFromAggregate", () => {
  it("reports unknown when no agent registration is linked", () => {
    expect(sessionSourceTypesFromAggregate(null)).toEqual(["unknown"])
    expect(sessionSourceTypesFromAggregate("")).toEqual(["unknown"])
  })

  it("splits distinct agent types from SQL aggregation", () => {
    expect(sessionSourceTypesFromAggregate("cli, tui")).toEqual(["cli", "tui"])
  })
})

describe("sessionSourceTypesFromObservability", () => {
  it("uses recorded usage sources and never assumes webui", () => {
    expect(sessionSourceTypesFromObservability(null, "console_assistant")).toEqual(["console_assistant"])
    expect(sessionSourceTypesFromObservability(null, null)).toEqual(["unknown"])
    expect(sessionSourceTypesFromObservability(null, "tui,tui")).toEqual(["tui"])
    expect(sessionSourceTypesFromObservability("desktop", "vscode")).toEqual(["vscode"])
    expect(sessionSourceLabel("unknown")).toBe("Unknown")
    expect(sessionSourceLabel("vscode")).toBe("VS Code")
  })
})

describe("sessionSourceLabel", () => {
  it("maps known agent types to display labels", () => {
    expect(sessionSourceLabel("webui")).toBe("WebUI")
    expect(sessionSourceLabel("desktop")).toBe("Desktop")
    expect(sessionSourceLabel("console_assistant")).toBe("Console Assistant")
  })

  it("passes through integration platform names", () => {
    expect(sessionSourceLabel("n8n")).toBe("n8n")
    expect(sessionSourceLabel("LangChain")).toBe("LangChain")
  })
})

describe("sessionSourceBadgeVariant", () => {
  it("uses cyan for integration platforms and integration type", () => {
    expect(sessionSourceBadgeVariant("integration")).toBe("cyan")
    expect(sessionSourceBadgeVariant("n8n")).toBe("cyan")
  })
})

describe("integrationFleetTypeLabel", () => {
  it("prefers integration key label over hostname", () => {
    expect(integrationFleetTypeLabel({ integrationLabel: "n8n", hostname: "n8n prod" })).toBe("n8n")
    expect(integrationFleetTypeLabel({ integrationLabel: null, hostname: "langchain" })).toBe("langchain")
  })
})
