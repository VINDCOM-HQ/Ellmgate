import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import http from "node:http"
import type { AddressInfo } from "node:net"
import { createServer, type ViteDevServer } from "vite"
import {
  ENGINE_PROXY_PREFIX,
  engineDevServer,
  engineProxy,
  isLoopbackHostHeader,
  stripEnginePrefix,
} from "./vite-engine-proxy"

describe("engineProxy", () => {
  it("is disabled without a target", () => {
    expect(engineProxy(undefined)).toBeUndefined()
    expect(engineProxy("")).toBeUndefined()
  })

  it("forwards the browser's Host header unchanged so the engine's loopback Host guard still applies", () => {
    const options = engineProxy("http://127.0.0.1:4096")?.[`${ENGINE_PROXY_PREFIX}/`]
    expect(options?.target).toBe("http://127.0.0.1:4096")
    expect(options?.ws).toBe(true)
    expect(options?.changeOrigin).toBe(false)
  })

  it("adds the engine credential only when one is given", () => {
    expect(engineProxy("http://127.0.0.1:4096")?.[`${ENGINE_PROXY_PREFIX}/`]?.headers).toBeUndefined()
    const options = engineProxy("http://127.0.0.1:4096", "Basic abc")?.[`${ENGINE_PROXY_PREFIX}/`]
    expect(options?.headers).toEqual({ Authorization: "Basic abc" })
  })

  it("refuses a non-loopback engine target", () => {
    expect(() => engineProxy("http://engine.example.com:4096")).toThrow(/loopback/)
    expect(() => engineProxy("not a url")).toThrow(/ELLMGATE_ENGINE_PROXY_TARGET/)
  })
})

describe("engineDevServer", () => {
  it("is disabled without a target", () => {
    expect(engineDevServer(undefined)).toBeUndefined()
  })

  it("binds the dev server to loopback and allows only loopback host names", () => {
    const server = engineDevServer("http://127.0.0.1:4096")
    expect(server?.host).toBe("127.0.0.1")
    expect(server?.allowedHosts).toEqual(["localhost", "127.0.0.1"])
    expect(Object.keys(server?.proxy ?? {})).toEqual([`${ENGINE_PROXY_PREFIX}/`])
  })
})

describe("isLoopbackHostHeader", () => {
  it("accepts loopback hosts with or without a port", () => {
    for (const host of ["127.0.0.1", "127.0.0.1:3333", "localhost", "localhost:3333", "[::1]:3333"]) {
      expect(isLoopbackHostHeader(host)).toBe(true)
    }
  })

  it("rejects anything else", () => {
    for (const host of [
      undefined,
      "",
      "attacker.example",
      "attacker.example:3333",
      "127.0.0.1.evil.example",
      "localhost.evil",
    ]) {
      expect(isLoopbackHostHeader(host)).toBe(false)
    }
  })
})

describe("stripEnginePrefix", () => {
  it("maps proxied paths back onto engine routes", () => {
    expect(stripEnginePrefix("/__engine/api/v1/sessions/ss_1/messages?limit=5")).toBe(
      "/api/v1/sessions/ss_1/messages?limit=5",
    )
    expect(stripEnginePrefix("/__engine/")).toBe("/")
  })

  it("collapses repeated leading slashes so a path can never look protocol-relative", () => {
    expect(stripEnginePrefix("/__engine//evil.example/x")).toBe("/evil.example/x")
  })

  it("leaves other paths alone", () => {
    expect(stripEnginePrefix("/assets/app.js")).toBe("/assets/app.js")
  })
})

describe("engine proxy against a hostile Host header", () => {
  const seen: string[] = []
  const upgrades: string[] = []
  let engine: http.Server
  let vite: ViteDevServer
  let port = 0

  const isLoopbackHost = (host: string | undefined) => /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host ?? "")

  const get = (path: string, host: string) =>
    new Promise<{ status: number; body: string }>((resolve, reject) => {
      http
        .get({ host: "127.0.0.1", port, path, headers: { host } }, (response) => {
          let body = ""
          response.on("data", (chunk) => (body += chunk))
          response.on("end", () => resolve({ status: response.statusCode ?? 0, body }))
        })
        .on("error", reject)
    })

  beforeAll(async () => {
    engine = http.createServer((request, response) => {
      seen.push(request.headers.host ?? "")
      response.statusCode = isLoopbackHost(request.headers.host) ? 200 : 403
      response.end(JSON.stringify({ host: request.headers.host }))
    })
    engine.on("upgrade", (request, socket) => {
      upgrades.push(request.headers.host ?? "")
      socket.end(
        ["HTTP/1.1 101 Switching Protocols", "Upgrade: websocket", "Connection: Upgrade", "", ""].join(
          String.fromCharCode(13, 10),
        ),
      )
    })
    await new Promise<void>((resolve) => engine.listen(0, "127.0.0.1", resolve))
    const target = `http://127.0.0.1:${(engine.address() as AddressInfo).port}`
    vite = await createServer({
      configFile: false,
      root: import.meta.dir,
      logLevel: "silent",
      server: { port: 0, strictPort: false, ...engineDevServer(target) },
    })
    await vite.listen()
    port = (vite.httpServer?.address() as AddressInfo).port
  })

  afterAll(async () => {
    await vite.close()
    engine.close()
  })

  it("passes a loopback request through with the browser's Host", async () => {
    const response = await get(`${ENGINE_PROXY_PREFIX}/api/v1/sessions`, `127.0.0.1:${port}`)
    expect(response.status).toBe(200)
    expect(JSON.parse(response.body).host).toBe(`127.0.0.1:${port}`)
  })

  it("never lets a DNS-rebinding Host reach the engine", async () => {
    const before = seen.length
    const response = await get(`${ENGINE_PROXY_PREFIX}/api/v1/sessions`, `attacker.example:${port}`)
    expect(response.status).toBe(403)
    expect(seen.slice(before).filter((host) => !isLoopbackHost(host))).toEqual([])
  })

  const upgrade = (host: string) =>
    new Promise<void>((resolve) => {
      const request = http.request({
        host: "127.0.0.1",
        port,
        path: `${ENGINE_PROXY_PREFIX}/api/v1/terminals/tm_1/stream`,
        headers: {
          host,
          connection: "Upgrade",
          upgrade: "websocket",
          "sec-websocket-version": "13",
          "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
        },
      })
      request.on("upgrade", (_response, socket) => {
        socket.destroy()
        resolve()
      })
      request.on("response", () => resolve())
      request.on("error", () => resolve())
      request.on("close", () => resolve())
      request.end()
    })

  it("never forwards a websocket upgrade with a hostile Host to the engine", async () => {
    await upgrade(`attacker.example:${port}`)
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(upgrades.filter((host) => !isLoopbackHostHeader(host))).toEqual([])
  })

  it("still forwards a loopback websocket upgrade", async () => {
    await upgrade(`127.0.0.1:${port}`)
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(upgrades).toContain(`127.0.0.1:${port}`)
  })
})
