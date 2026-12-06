import { describe, expect, test } from "bun:test"
import { selectDeclarativePluginsByIdentity, validateDeclarativePluginIdentity } from "./declarative-plugin-validation"

const manifest = {
  apiVersion: "ellmgate.plugin/v1",
  name: "weather",
  description: "Weather",
  tools: [
    {
      name: "current",
      description: "Current weather",
      request: { method: "GET", url: "https://weather.example/current" },
    },
  ],
}

describe("validateDeclarativePluginIdentity", () => {
  test("accepts a valid manifest whose canonical name matches the record", () => {
    expect(validateDeclarativePluginIdentity("weather", manifest)).toEqual([])
  })

  test("rejects a valid manifest stored under a different name", () => {
    expect(validateDeclarativePluginIdentity("forecast", manifest)).toEqual([
      'Manifest name must match plugin name "forecast"',
    ])
  })

  test("preserves manifest parser errors", () => {
    expect(validateDeclarativePluginIdentity("weather", { ...manifest, apiVersion: "invalid" }).length).toBeGreaterThan(
      0,
    )
  })
})

describe("selectDeclarativePluginsByIdentity", () => {
  test("supports a legacy record name when its manifest identity is unique", () => {
    const legacy = { name: "old-weather", manifest }
    expect(selectDeclarativePluginsByIdentity([legacy], ["weather"])).toEqual([legacy])
  })

  test("fails closed when legacy rows claim the same manifest identity", () => {
    const rows = [
      { name: "old-weather-a", manifest },
      { name: "old-weather-b", manifest },
    ]
    expect(() => selectDeclarativePluginsByIdentity(rows, ["weather"])).toThrow(/identity "weather" is ambiguous/)
  })
})
