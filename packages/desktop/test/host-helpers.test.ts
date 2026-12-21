import type { ClientOptions } from "@tauri-apps/plugin-http"
import { describe, expect, it } from "bun:test"
import { deferredStorage } from "../src/host/deferred-storage"
import { inMemoryBackend, type KeyValueBackend } from "../src/host/kv-backend"
import { basicCredential, withSidecarAuth } from "../src/host/sidecar-auth"
import { stagedUpdateFlow, type InstallableUpdate } from "../src/host/staged-update"
import { storageRegistry } from "../src/host/storage-registry"

function countingBackend() {
  const inner = inMemoryBackend()
  const writes: string[] = []
  const backend: KeyValueBackend = {
    ...inner,
    set: async (key, value) => {
      writes.push(`set:${key}`)
      return inner.set(key, value)
    },
    delete: async (key) => {
      writes.push(`delete:${key}`)
      return inner.delete(key)
    },
  }
  return { backend, writes }
}

describe("deferred storage", () => {
  it("serves staged values before they are written", async () => {
    const { backend, writes } = countingBackend()
    const storage = deferredStorage(async () => backend, 10_000)
    await storage.setItem("a", "1")
    expect(await storage.getItem("a")).toBe("1")
    expect(writes).toEqual([])
    await storage.removeItem("a")
    expect(await storage.getItem("a")).toBeNull()
  })

  it("coalesces writes and persists on flush", async () => {
    const { backend, writes } = countingBackend()
    const storage = deferredStorage(async () => backend, 10_000)
    await storage.setItem("a", "1")
    await storage.setItem("a", "2")
    await storage.setItem("b", "3")
    await storage.removeItem("b")
    await storage.flush()
    expect(writes).toEqual(["set:a", "delete:b"])
    expect(await backend.get("a")).toBe("2")
    expect(await storage.getLength()).toBe(1)
    expect(await storage.key(0)).toBe("a")
  })

  it("writes after the debounce delay", async () => {
    const { backend, writes } = countingBackend()
    const storage = deferredStorage(async () => backend, 5)
    await storage.setItem("k", "v")
    await Bun.sleep(30)
    expect(writes).toEqual(["set:k"])
  })

  it("clears staged and persisted values", async () => {
    const { backend } = countingBackend()
    await backend.set("old", "x")
    const storage = deferredStorage(async () => backend, 10_000)
    await storage.setItem("new", "y")
    await storage.clear()
    await storage.flush()
    expect(await backend.keys()).toEqual([])
  })

  it("returns null for missing keys and survives backend read failures", async () => {
    const failing: KeyValueBackend = { ...inMemoryBackend(), get: async () => Promise.reject(new Error("io")) }
    const storage = deferredStorage(async () => failing, 10_000)
    expect(await storage.getItem("missing")).toBeNull()
  })
})

describe("storage registry", () => {
  it("reuses one handle per name and falls back to memory when the store cannot open", async () => {
    const opened: string[] = []
    const registry = storageRegistry(async (name) => {
      opened.push(name)
      throw new Error("no store")
    })
    const first = registry.open()
    expect(registry.open("default.dat")).toBe(first)
    await first.setItem("x", "1")
    await registry.flushAll()
    expect(await first.getItem("x")).toBe("1")
    expect(opened).toEqual(["default.dat"])
  })
})

describe("sidecar auth", () => {
  it("rejects non-loopback HTTP Engine requests before reaching the transport", async () => {
    const fake = async () => {
      throw new Error("unexpected transport call")
    }
    const transport = Object.assign(fake, { preconnect: globalThis.fetch.preconnect })
    const fetchEngine = withSidecarAuth(transport, () => null)
    await expect(fetchEngine("http://127.0.0.1:4096/health")).rejects.toThrow("loopback destination")
    await expect(fetchEngine("http://192.168.0.10:4096/health")).rejects.toThrow("loopback destination")
    await expect(fetchEngine(new Request("http://engine.example.test/health"))).rejects.toThrow("loopback destination")
  })

  it("uses the current sidecar credentials only for its exact loopback origin", async () => {
    const seen: Array<{ url: string; auth: string | null; kept: string | null; redirect: RequestRedirect }> = []
    const fake = async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init)
      seen.push({
        url: request.url,
        auth: request.headers.get("Authorization"),
        kept: request.headers.get("X-Keep"),
        redirect: request.redirect,
      })
      return new Response("")
    }
    const transport = Object.assign(fake, { preconnect: globalThis.fetch.preconnect })
    const sidecar: { url: string; password: string | null } = { url: "http://127.0.0.1:4096", password: "fixture" }
    const authed = withSidecarAuth(transport, () => sidecar, true)
    await authed("http://127.0.0.1:4096/x", { headers: { "X-Keep": "plain" } })
    await authed(new Request("http://127.0.0.1:4096/y"), { headers: { "X-Keep": "override" } })
    await authed(new URL("http://127.0.0.1:4097/health"))
    await authed("http://localhost:4096/health")
    await authed("https://127.0.0.1:4096/health")
    sidecar.url = "http://127.0.0.1:4097"
    sidecar.password = "rotated-fixture"
    await authed("http://127.0.0.1:4096/health")
    await authed("http://127.0.0.1:4097/health")
    sidecar.url = "https://dev-engine.example.test"
    await authed("https://dev-engine.example.test/health")
    sidecar.password = null
    await authed("https://dev-engine.example.test/health", { headers: { Authorization: "Bearer caller-owned" } })
    expect(seen.map(({ auth }) => auth)).toEqual([
      basicCredential("fixture"),
      basicCredential("fixture"),
      null,
      null,
      null,
      null,
      basicCredential("rotated-fixture"),
      null,
      "Bearer caller-owned",
    ])
    expect(seen.slice(0, 2).map(({ kept }) => kept)).toEqual(["plain", "override"])
    expect(seen.every(({ redirect }) => redirect === "error")).toBe(true)
    expect(basicCredential("fixture")).toBe(`Basic ${btoa("ellmgate:fixture")}`)
  })

  it("rejects redirects while allowing 304 and forces native loopback requests to connect directly", async () => {
    const limits: Array<number | undefined> = []
    const proxies: Array<ClientOptions["proxy"]> = []
    const fake = async (_input: RequestInfo | URL, init?: RequestInit & ClientOptions) => {
      limits.push(init?.maxRedirections)
      proxies.push(init?.proxy)
      return new Response(null, { status: limits.length < 3 ? 302 : 304 })
    }
    const transport = Object.assign(fake, { preconnect: globalThis.fetch.preconnect })
    const url = "http://127.0.0.1:4096"
    const authed = withSidecarAuth(transport, () => ({ url, password: "fixture" }), true)
    await expect(authed(new Request(url, { redirect: "follow" }))).rejects.toThrow("cannot follow redirects")
    await expect(authed("https://dev-engine.example.test/health")).rejects.toThrow("cannot follow redirects")
    expect((await authed("https://dev-engine.example.test/health")).status).toBe(304)
    expect(limits).toEqual([0, 0, 0])
    expect(proxies).toEqual([{ all: { url, noProxy: "*" } }, undefined, undefined])
  })

  it("never passes dangerous TLS settings, which the native HTTP plugin refuses without its feature flag", async () => {
    const options: Array<RequestInit & ClientOptions> = []
    const fake = async (_input: RequestInfo | URL, init?: RequestInit & ClientOptions) => {
      options.push(init ?? {})
      return new Response(null, { status: 204 })
    }
    const transport = Object.assign(fake, { preconnect: globalThis.fetch.preconnect })
    const url = "http://127.0.0.1:4096"
    const authed = withSidecarAuth(transport, () => ({ url, password: "fixture" }), true)
    await authed(`${url}/api/v1/provisioning/applications`, { method: "POST" })
    await authed("https://dev-engine.example.test/health")
    expect(options).toHaveLength(2)
    expect(options.every((init) => !("danger" in init))).toBe(true)
  })

  it("forwards the Request abort signal across the native transport bridge", async () => {
    const seen: Array<AbortSignal | null | undefined> = []
    const fake = async (_input: RequestInfo | URL, init?: RequestInit) => {
      seen.push(init?.signal)
      return new Response(null, { status: 204 })
    }
    const transport = Object.assign(fake, { preconnect: globalThis.fetch.preconnect })
    const fetchEngine = withSidecarAuth(transport, () => null)
    const controller = new AbortController()
    const request = new Request("https://dev-engine.example.test/health", { signal: controller.signal })
    const override = new AbortController()
    await fetchEngine(request)
    await fetchEngine(request, { signal: override.signal })
    await fetchEngine(request, { signal: null })
    controller.abort()
    expect(seen[0]?.aborted).toBe(true)
    expect(seen[1]).toBe(override.signal)
    expect(seen[2]).toBeNull()
  })

  it("never sends the sidecar credential to a redirect destination", async () => {
    let destinationRequests = 0
    const destination = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        destinationRequests++
        return new Response("unexpected redirect")
      },
    })
    const sidecar = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        expect(request.headers.get("Authorization")).toBe(basicCredential("fixture"))
        return Response.redirect(destination.url, 307)
      },
    })
    try {
      const request = withSidecarAuth(globalThis.fetch, () => ({ url: sidecar.url.href, password: "fixture" }), true)
      await expect(request(sidecar.url)).rejects.toThrow()
      expect(destinationRequests).toBe(0)
    } finally {
      sidecar.stop(true)
      destination.stop(true)
    }
  })
})

describe("staged update flow", () => {
  function fakeUpdate(downloadOk: boolean, log: string[]): InstallableUpdate {
    return {
      version: "9.9.9",
      download: async () => (downloadOk ? undefined : Promise.reject(new Error("net"))),
      install: async () => log.push("install"),
    }
  }

  it("says updates are managed when self-update is disabled, without looking", async () => {
    const log: string[] = []
    const looked: string[] = []
    const flow = stagedUpdateFlow({
      enabled: false,
      find: async () => {
        looked.push("find")
        return fakeUpdate(true, log)
      },
      beforeInstall: async () => undefined,
    })
    expect(await flow.checkUpdate()).toEqual({ updateAvailable: false, managed: true })
    expect(looked).toEqual([])
    await flow.update("9.9.9")
    expect(log).toEqual([])
  })

  it("installs only a downloaded update", async () => {
    const log: string[] = []
    const flow = stagedUpdateFlow({
      enabled: true,
      find: async () => fakeUpdate(true, log),
      beforeInstall: async () => {
        log.push("before")
      },
    })
    await flow.update("9.9.9")
    expect(log).toEqual([])
    expect(await flow.checkUpdate()).toEqual({ updateAvailable: true, version: "9.9.9" })
    await flow.update("9.9.9")
    expect(log).toEqual(["before", "install"])
  })

  it("accepts only the approved version and consumes the staged update once", async () => {
    const log: string[] = []
    const flow = stagedUpdateFlow({
      enabled: true,
      find: async () => fakeUpdate(true, log),
      beforeInstall: async () => {
        log.push("before")
      },
    })

    await flow.checkUpdate()
    expect(await flow.update("9.9.8")).toBe(false)
    const attempts = await Promise.all([flow.update("9.9.9"), flow.update("9.9.9")])
    expect(attempts).toEqual([true, false])
    expect(log).toEqual(["before", "install"])
  })

  it("clears a staged update when a newer check cannot download its replacement", async () => {
    const log: string[] = []
    let downloadable = true
    const flow = stagedUpdateFlow({
      enabled: true,
      find: async () => fakeUpdate(downloadable, log),
      beforeInstall: async () => undefined,
    })

    await flow.checkUpdate()
    downloadable = false
    await expect(flow.checkUpdate()).rejects.toThrow("net")
    expect(await flow.update("9.9.9")).toBe(false)
    expect(log).toEqual([])
  })

  it("reports installation errors without reusing the failed staged update", async () => {
    const flow = stagedUpdateFlow({
      enabled: true,
      find: async () => ({
        ...fakeUpdate(true, []),
        install: async () => {
          throw new Error("installer failed")
        },
      }),
      beforeInstall: async () => undefined,
    })

    await flow.checkUpdate()
    await expect(flow.update("9.9.9")).rejects.toThrow("installer failed")
    expect(await flow.update("9.9.9")).toBe(false)
  })

  it("reports no update only when the lookup finds none", async () => {
    const flow = stagedUpdateFlow({
      enabled: true,
      find: async () => null,
      beforeInstall: async () => undefined,
    })
    expect(await flow.checkUpdate()).toEqual({ updateAvailable: false })
  })

  it("reports a failed download or lookup as a failure, not as no update", async () => {
    const log: string[] = []
    const failedDownload = stagedUpdateFlow({
      enabled: true,
      find: async () => fakeUpdate(false, log),
      beforeInstall: async () => undefined,
    })
    await expect(failedDownload.checkUpdate()).rejects.toThrow("net")
    const failedLookup = stagedUpdateFlow({
      enabled: true,
      find: async () => Promise.reject(new Error("offline")),
      beforeInstall: async () => undefined,
    })
    await expect(failedLookup.checkUpdate()).rejects.toThrow("offline")
    await failedLookup.update("9.9.9")
    expect(log).toEqual([])
  })
})
