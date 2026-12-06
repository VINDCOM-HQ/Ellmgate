import { describe, it, expect, beforeEach } from "bun:test"
import { createHash } from "node:crypto"
import {
  FIRST_RUN_SETUP_CODE_BYTES,
  FIRST_RUN_SETUP_CODE_ENTROPY_BITS,
  FirstRunSetupCode,
} from "./first-run-setup-code"
import { redactFirstRunSetupCode } from "./first-run-setup-code-format"

const CODE_IN_LINE = /First-run setup code: ([0-9A-Z]{4}(?:-[0-9A-Z]{4})+) /

async function boot(
  options: { open?: boolean; preset?: string } = {},
): Promise<{ lines: string[]; code: string | null }> {
  const lines: string[] = []
  await FirstRunSetupCode.prepareAtBoot({
    setupOpen: async () => options.open ?? true,
    presetToken: () => options.preset,
    log: (line) => lines.push(line),
  })
  const match = lines.map((line) => CODE_IN_LINE.exec(line)).find((found) => found !== null)
  return { lines, code: match?.[1] ?? null }
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex")
}

describe("FirstRunSetupCode", () => {
  beforeEach(() => {
    FirstRunSetupCode.invalidate()
  })

  it("draws at least 128 bits from the CSPRNG and renders hyphenated Crockford groups of four", async () => {
    expect(FIRST_RUN_SETUP_CODE_ENTROPY_BITS).toBeGreaterThanOrEqual(128)
    expect(FIRST_RUN_SETUP_CODE_BYTES * 8).toBe(FIRST_RUN_SETUP_CODE_ENTROPY_BITS)
    const { code } = await boot()
    expect(code).not.toBeNull()
    const symbols = (code ?? "").replaceAll("-", "")
    expect(symbols).toMatch(/^[0-9ABCDEFGHJKMNPQRSTVWXYZ]+$/)
    expect(symbols.length * 5).toBeGreaterThanOrEqual(FIRST_RUN_SETUP_CODE_ENTROPY_BITS)
    expect(code).toMatch(/^[0-9A-Z]{4}(?:-[0-9A-Z]{4})+$/)
  })

  it("prints exactly one line, which contains the code and where to enter it", async () => {
    const { lines, code } = await boot()
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain(code ?? "missing")
    expect(lines[0]).toContain("Enter it at /setup.")
    expect(lines[0]).toContain("valid until setup completes or the console restarts")
  })

  it("keeps only the SHA-256 digest of the normalised code", async () => {
    const { code } = await boot()
    const stored = FirstRunSetupCode.storedDigestHex()
    expect(stored).toBe(sha256Hex((code ?? "").replaceAll("-", "")))
    expect(stored).not.toContain((code ?? "").replaceAll("-", ""))
  })

  it("accepts the code with or without hyphens, spaces or lower case", async () => {
    const { code } = await boot()
    const raw = code ?? ""
    expect(FirstRunSetupCode.matches(raw)).toBe(true)
    expect(FirstRunSetupCode.matches(raw.replaceAll("-", " ").toLowerCase())).toBe(true)
    expect(FirstRunSetupCode.matches(raw.replaceAll("-", ""))).toBe(true)
  })

  it("rejects a missing, empty, oversized or wrong code", async () => {
    const { code } = await boot()
    expect(FirstRunSetupCode.matches(undefined)).toBe(false)
    expect(FirstRunSetupCode.matches("")).toBe(false)
    expect(FirstRunSetupCode.matches("A".repeat(300))).toBe(false)
    const raw = code ?? ""
    const flipped = `${raw.charAt(0) === "A" ? "B" : "A"}${raw.slice(1)}`
    expect(FirstRunSetupCode.matches(flipped)).toBe(false)
  })

  it("generates a different code on every boot and the previous one stops working", async () => {
    const first = await boot()
    const second = await boot()
    expect(first.code).not.toBe(second.code)
    expect(FirstRunSetupCode.matches(first.code)).toBe(false)
    expect(FirstRunSetupCode.matches(second.code)).toBe(true)
  })

  it("stops accepting the code once invalidated", async () => {
    const { code } = await boot()
    FirstRunSetupCode.invalidate()
    expect(FirstRunSetupCode.matches(code)).toBe(false)
    expect(FirstRunSetupCode.storedDigestHex()).toBeNull()
  })

  it("issues nothing when setup is already complete", async () => {
    const { lines } = await boot({ open: false })
    expect(lines).toEqual([])
    expect(FirstRunSetupCode.active()).toBe(false)
  })

  it("uses ADMIN_SETUP_TOKEN as the code without ever printing it", async () => {
    const preset = "preset-token-for-automated-deploys-0123456789"
    const { lines } = await boot({ preset })
    expect(lines).toHaveLength(1)
    expect(lines.join("\n")).not.toContain(preset)
    expect(FirstRunSetupCode.source()).toBe("preset")
    expect(FirstRunSetupCode.matches(preset)).toBe(true)
  })

  it("redacts the code from copies of the log line that leave the console output", async () => {
    const { lines, code } = await boot()
    const redacted = redactFirstRunSetupCode(lines[0] ?? "")
    expect(redacted).not.toContain(code ?? "missing")
    expect(redacted).toContain("First-run setup code: [REDACTED]")
  })
})
