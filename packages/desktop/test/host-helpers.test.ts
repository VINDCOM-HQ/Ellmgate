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
  it("adds basic auth to plain and Request inputs when a secret exists", async () => {
    const seen: Array<string | null> = []
    const fake = async (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = input instanceof Request ? input.headers : new Headers(init?.headers)
      seen.push(headers.get("Authorization"))
      return new Response("")
    }
    const transport = Object.assign(fake, { preconnect: globalThis.fetch.preconnect })
    const secret: { value: string | null } = { value: "s3cret" }
    const authed = withSidecarAuth(transport, () => secret.value)
    await authed("http://127.0.0.1:4096/x", { headers: { "X-A": "1" } })
    await authed(new Request("http://127.0.0.1:4096/y"))
    secret.value = null
    await authed("http://127.0.0.1:4096/z")
    expect(seen).toEqual([basicCredential("s3cret"), basicCredential("s3cret"), null])
    expect(basicCredential("s3cret")).toBe(`Basic ${btoa("ellmgate:s3cret")}`)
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
    await flow.update()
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
    await flow.update()
    expect(log).toEqual([])
    expect(await flow.checkUpdate()).toEqual({ updateAvailable: true, version: "9.9.9" })
    await flow.update()
    expect(log).toEqual(["before", "install"])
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
    await failedLookup.update()
    expect(log).toEqual([])
  })
})
