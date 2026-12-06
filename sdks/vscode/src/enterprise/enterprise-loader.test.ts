import { describe, it, expect } from "bun:test"
import { createSeam, EnterpriseEditionRequired } from "./enterprise-loader"

describe("createSeam", () => {
  it("returns the loaded module when enterprise-core is present", async () => {
    const seam = createSeam(async () => ({ value: 42 }))
    const mod = await seam()
    expect(mod.value).toBe(42)
  })

  it("caches the module — load runs once across calls", async () => {
    let calls = 0
    const seam = createSeam(async () => {
      calls++
      return { id: calls }
    })
    const a = await seam()
    const b = await seam()
    expect(calls).toBe(1)
    expect(a).toBe(b)
  })

  it("shares a single in-flight load across concurrent callers", async () => {
    let calls = 0
    const seam = createSeam(async () => {
      calls++
      return { id: calls }
    })
    const [a, b] = await Promise.all([seam(), seam()])
    expect(calls).toBe(1)
    expect(a).toBe(b)
  })

  it("fails closed with EnterpriseEditionRequired when the module is absent", async () => {
    const seam = createSeam(async () => {
      throw new Error("Cannot find module '@vindcom/enterprise-core/...'")
    })
    await expect(seam()).rejects.toBeInstanceOf(EnterpriseEditionRequired)
  })

  it("passes an EnterpriseEditionRequired through unwrapped", async () => {
    const original = new EnterpriseEditionRequired()
    const seam = createSeam(async () => {
      throw original
    })
    await expect(seam()).rejects.toBe(original)
  })

  it("does not cache a failure — a later call retries the load", async () => {
    let calls = 0
    const seam = createSeam<{ ok: boolean }>(async () => {
      calls++
      if (calls === 1) throw new Error("absent on first attempt")
      return { ok: true }
    })
    await expect(seam()).rejects.toBeInstanceOf(EnterpriseEditionRequired)
    const mod = await seam()
    expect(mod.ok).toBe(true)
    expect(calls).toBe(2)
  })
})
