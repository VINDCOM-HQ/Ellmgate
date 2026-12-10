import { describe, expect, it } from "bun:test"
import { loopbackWebuiOrigins } from "./loopback-webui-origins"

describe("loopback webui origins", () => {
  it("allows the local WebUI when the console itself is loopback HTTP", () => {
    expect(loopbackWebuiOrigins("http://localhost:3000")).toEqual([
      "http://localhost:4455",
      "http://127.0.0.1:4455",
    ])
    expect(loopbackWebuiOrigins("http://127.0.0.1:3000/")).toEqual([
      "http://localhost:4455",
      "http://127.0.0.1:4455",
    ])
  })

  it("does not allow the local WebUI for an HTTPS or non-loopback console", () => {
    expect(loopbackWebuiOrigins("https://localhost:3000")).toEqual([])
    expect(loopbackWebuiOrigins("http://192.168.50.20:3000")).toEqual([])
    expect(loopbackWebuiOrigins("https://console.corp.example")).toEqual([])
    expect(loopbackWebuiOrigins("not a url")).toEqual([])
  })
})
