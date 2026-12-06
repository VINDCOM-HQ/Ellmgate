import { describe, expect, it } from "bun:test"
import { EngineListening } from "./engine-listening"

describe("EngineListening.port", () => {
  it("reads the port from the exact line the engine prints", () => {
    expect(EngineListening.port("ellmgate engine listening on http://127.0.0.1:41234")).toBe(41234)
    expect(EngineListening.port("ellmgate engine listening on http://127.0.0.1:41234\r")).toBe(41234)
  })

  it("refuses any other host, scheme, prefix, suffix or port", () => {
    for (const line of [
      "ellmgate engine listening on http://evil.example:41234",
      "ellmgate engine listening on http://127.0.0.1.evil.example:41234",
      "ellmgate engine listening on https://127.0.0.1:41234",
      "ellmgate engine listening on http://localhost:41234",
      "warning: ellmgate engine listening on http://127.0.0.1:41234",
      "ellmgate engine listening on http://127.0.0.1:41234/x",
      "ellmgate engine listening on http://127.0.0.1:41234 extra",
      "ellmgate engine listening on http://127.0.0.1:0",
      "ellmgate engine listening on http://127.0.0.1:65536",
      "ellmgate engine listening on http://127.0.0.1:041234",
      "listening on http://127.0.0.1:41234",
      "ellmgate engine listening on unix:/tmp/engine.sock",
    ]) {
      expect({ line, port: EngineListening.port(line) }).toEqual({ line, port: undefined })
    }
  })
})

describe("EngineListening.reader", () => {
  it("finds the line across split chunks and ignores earlier lines", () => {
    const reader = EngineListening.reader()
    expect(reader.push("loading config\nellmgate engine listen")).toBeUndefined()
    expect(reader.push("ing on http://127.0.0.1:")).toBeUndefined()
    expect(reader.push("5000\n")).toBe(5000)
  })

  it("waits for the end of the line so a longer forged line cannot match early", () => {
    const reader = EngineListening.reader()
    expect(reader.push("ellmgate engine listening on http://127.0.0.1:5000")).toBeUndefined()
    expect(reader.push(".evil.example:1\n")).toBeUndefined()
  })

  it("stops buffering an endless line", () => {
    const reader = EngineListening.reader()
    expect(reader.push("x".repeat(70_000))).toBeUndefined()
    expect(reader.push("ellmgate engine listening on http://127.0.0.1:5002\n")).toBeUndefined()
    expect(reader.push("ellmgate engine listening on http://127.0.0.1:5001\n")).toBe(5001)
  })
})

describe("EngineListening.baseUrl", () => {
  it("builds the loopback URL itself", () => {
    expect(EngineListening.baseUrl(5000)).toBe("http://127.0.0.1:5000")
  })
})
