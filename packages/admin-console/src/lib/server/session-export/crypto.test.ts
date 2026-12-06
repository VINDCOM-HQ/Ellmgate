import { describe, expect, it } from "bun:test"
import { staticTenantKeyRing } from "../tenant-key-ring.test-fixture"
import { openContent, openTitle, sealExport, SessionExportSealError, type SealContext } from "./crypto"

const DEK = staticTenantKeyRing({ 1: "a".repeat(64) })
const OTHER_DEK = staticTenantKeyRing({ 1: "b".repeat(64) })
const CONTEXT: SealContext = {
  tenantId: "00000000-0000-4000-8000-000000000001",
  exportId: "00000000-0000-4000-8000-000000000002",
  ownerUserId: "00000000-0000-4000-8000-000000000003",
  formatVersion: 2,
  contentSha256: "c".repeat(64),
}
const CONTENT = '{"format":"ellmgate.session-export","version":2}'

async function sealed() {
  return sealExport(CONTEXT, "A private title", CONTENT, DEK)
}

function tamper(ciphertext: string): string {
  const index = ciphertext.length - 6
  const flipped = ciphertext[index] === "A" ? "B" : "A"
  return `${ciphertext.slice(0, index)}${flipped}${ciphertext.slice(index + 1)}`
}

describe("session export sealing", () => {
  it("round-trips title and content under the tenant DEK with ek2 envelopes", async () => {
    const { titleEnc, contentEnc } = await sealed()
    expect(titleEnc.startsWith("ek2:")).toBe(true)
    expect(contentEnc?.startsWith("ek2:")).toBe(true)
    expect(titleEnc).not.toContain("private")
    expect(await openTitle(titleEnc, CONTEXT, DEK)).toBe("A private title")
    expect(await openContent(contentEnc!, CONTEXT, DEK)).toBe(CONTENT)
  })

  it("seals no content for a gateway export", async () => {
    const result = await sealExport({ ...CONTEXT, contentSha256: null }, "t", null, DEK)
    expect(result.contentEnc).toBeNull()
    expect(await openTitle(result.titleEnc, { ...CONTEXT, contentSha256: null }, DEK)).toBe("t")
  })

  const swaps: Array<[string, SealContext]> = [
    ["export id", { ...CONTEXT, exportId: "00000000-0000-4000-8000-0000000000ff" }],
    ["owner", { ...CONTEXT, ownerUserId: "00000000-0000-4000-8000-0000000000ee" }],
    ["tenant", { ...CONTEXT, tenantId: "00000000-0000-4000-8000-0000000000dd" }],
    ["content digest", { ...CONTEXT, contentSha256: "d".repeat(64) }],
    ["format version", { ...CONTEXT, formatVersion: 3 }],
  ]

  for (const [label, swapped] of swaps) {
    it(`refuses to open content when the AAD ${label} is swapped`, async () => {
      const { contentEnc, titleEnc } = await sealed()
      await expect(openContent(contentEnc!, swapped, DEK)).rejects.toBeInstanceOf(SessionExportSealError)
      await expect(openTitle(titleEnc, swapped, DEK)).rejects.toBeInstanceOf(SessionExportSealError)
    })
  }

  it("refuses to open a title ciphertext as content and vice versa", async () => {
    const { contentEnc, titleEnc } = await sealed()
    await expect(openContent(titleEnc, CONTEXT, DEK)).rejects.toBeInstanceOf(SessionExportSealError)
    await expect(openTitle(contentEnc!, CONTEXT, DEK)).rejects.toBeInstanceOf(SessionExportSealError)
  })

  it("refuses tampered ciphertext and a different key", async () => {
    const { contentEnc } = await sealed()
    await expect(openContent(tamper(contentEnc!), CONTEXT, DEK)).rejects.toBeInstanceOf(SessionExportSealError)
    await expect(openContent(contentEnc!, CONTEXT, OTHER_DEK)).rejects.toBeInstanceOf(SessionExportSealError)
  })

  it("refuses a legacy non-AAD envelope", async () => {
    await expect(openContent("ek1:abc", CONTEXT, DEK)).rejects.toBeInstanceOf(SessionExportSealError)
  })
})
