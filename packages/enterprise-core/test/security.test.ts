import { test, expect, describe } from "bun:test"
import { ConfigIntegrity } from "@vindcom/platform-core/security/config-integrity"
import { Encryption } from "@vindcom/platform-core/security/encryption"
import { RateLimiter } from "@vindcom/platform-core/security/rate-limiter"

describe("ConfigIntegrity", () => {
  const testKey = "test-signing-key-for-unit-tests"
  const testContent = '{"setting":"value","nested":{"a":1}}'

  test("sign produces consistent hex string", async () => {
    const sig1 = await ConfigIntegrity.sign(testContent, testKey)
    const sig2 = await ConfigIntegrity.sign(testContent, testKey)
    expect(sig1).toBe(sig2)
    expect(sig1).toMatch(/^[0-9a-f]{64}$/)
  })

  test("verify returns true for valid signature", async () => {
    const signature = await ConfigIntegrity.sign(testContent, testKey)
    expect(await ConfigIntegrity.verify(testContent, signature, testKey)).toBe(true)
  })

  test("verify returns false for tampered content", async () => {
    const signature = await ConfigIntegrity.sign(testContent, testKey)
    expect(await ConfigIntegrity.verify("tampered", signature, testKey)).toBe(false)
  })

  test("verify returns false for wrong key", async () => {
    const signature = await ConfigIntegrity.sign(testContent, testKey)
    expect(await ConfigIntegrity.verify(testContent, signature, "wrong-key")).toBe(false)
  })
})

describe("Encryption", () => {
  const testKey = "test-encryption-key-256-bits-long!!"
  const plaintext = "Sensitive data: API key = sk_live_abc123"

  test("encrypt and decrypt round-trip", async () => {
    const encrypted = await Encryption.encrypt(plaintext, testKey)
    const decrypted = await Encryption.decrypt(encrypted, testKey)
    expect(decrypted).toBe(plaintext)
  })

  test("decrypt fails with wrong key", async () => {
    const encrypted = await Encryption.encrypt(plaintext, testKey)
    await expect(Encryption.decrypt(encrypted, "wrong-key")).rejects.toThrow()
  })

  test("encrypt produces different ciphertext each time (random IV)", async () => {
    const encrypted1 = await Encryption.encrypt(plaintext, testKey)
    const encrypted2 = await Encryption.encrypt(plaintext, testKey)
    expect(encrypted1).not.toBe(encrypted2)

    const decrypted1 = await Encryption.decrypt(encrypted1, testKey)
    const decrypted2 = await Encryption.decrypt(encrypted2, testKey)
    expect(decrypted1).toBe(plaintext)
    expect(decrypted2).toBe(plaintext)
  })
})

describe("RateLimiter", () => {
  test("consume returns true when tokens available", () => {
    const limiter = RateLimiter.create({ maxTokens: 5, refillRate: 5, refillInterval: 60000 })
    expect(limiter.consume("user-1")).toBe(true)
  })

  test("consume returns false when bucket empty", () => {
    const limiter = RateLimiter.create({ maxTokens: 2, refillRate: 2, refillInterval: 60000 })
    limiter.consume("user-1")
    limiter.consume("user-1")
    expect(limiter.consume("user-1")).toBe(false)
  })

  test("remaining decrements correctly", () => {
    const limiter = RateLimiter.create({ maxTokens: 5, refillRate: 5, refillInterval: 60000 })
    expect(limiter.remaining("user-1")).toBe(5)
    limiter.consume("user-1")
    expect(limiter.remaining("user-1")).toBe(4)
  })

  test("reset clears bucket", () => {
    const limiter = RateLimiter.create({ maxTokens: 3, refillRate: 3, refillInterval: 60000 })
    limiter.consume("user-1")
    limiter.consume("user-1")
    expect(limiter.remaining("user-1")).toBe(1)
    limiter.reset("user-1")
    expect(limiter.remaining("user-1")).toBe(3)
  })

  test("refill adds tokens over time", async () => {
    const limiter = RateLimiter.create({ maxTokens: 5, refillRate: 5, refillInterval: 50 })
    for (let i = 0; i < 5; i++) limiter.consume("user-1")
    expect(limiter.consume("user-1")).toBe(false)
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(limiter.consume("user-1")).toBe(true)
  })

  test("cleanup removes old entries", async () => {
    const limiter = RateLimiter.create({ maxTokens: 5, refillRate: 5, refillInterval: 60000 })
    limiter.consume("old-user")
    await new Promise((resolve) => setTimeout(resolve, 10))
    limiter.cleanup(5)
    expect(limiter.remaining("old-user")).toBe(5)
  })

  test("DEFAULTS have expected values", () => {
    expect(RateLimiter.DEFAULTS.api).toEqual({ maxTokens: 600, refillRate: 600, refillInterval: 60000 })
    expect(RateLimiter.DEFAULTS.auth).toEqual({ maxTokens: 10, refillRate: 10, refillInterval: 300000 })
    expect(RateLimiter.DEFAULTS.heartbeat).toEqual({ maxTokens: 100, refillRate: 100, refillInterval: 60000 })
  })
})
