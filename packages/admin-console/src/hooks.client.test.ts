import { describe, expect, it } from "bun:test"
import { z } from "zod"

describe("client hooks", () => {
  it("switch zod to jitless parsing so it never probes new Function under the console CSP", async () => {
    expect(z.config().jitless).not.toBe(true)
    await import("./hooks.client")
    expect(z.config().jitless).toBe(true)
  })

  it("leave object parsing working after the switch", async () => {
    await import("./hooks.client")
    const schema = z.object({ email: z.string().email() }).strict()
    expect(schema.safeParse({ email: "a@example.test" }).success).toBe(true)
    expect(schema.safeParse({ email: "a@example.test", extra: 1 }).success).toBe(false)
  })
})
