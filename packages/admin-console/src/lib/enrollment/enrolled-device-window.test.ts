import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import {
  ATTESTATION_WINDOW_MAX_HOURS,
  ATTESTATION_WINDOW_MIN_HOURS,
  attestationWindowChange,
} from "#lib/enrollment/enrolled-device-view.ts"

const CARD = readFileSync(join(import.meta.dir, "..", "components", "settings", "EnrolledDeviceCard.svelte"), "utf8")
const MARKUP = CARD.slice(CARD.indexOf("</script>"))

describe("attestationWindowChange", () => {
  it("uses the shared schema bounds of 1 to 168 hours", () => {
    expect(ATTESTATION_WINDOW_MIN_HOURS).toBe(1)
    expect(ATTESTATION_WINDOW_MAX_HOURS).toBe(168)
  })

  it("classifies a shorter window as a narrowing that needs no step-up", () => {
    expect(attestationWindowChange(24, "12")).toEqual({ kind: "narrow", hours: 12 })
    expect(attestationWindowChange(24, " 1 ")).toEqual({ kind: "narrow", hours: 1 })
  })

  it("classifies a longer window as a widening that needs the owner's step-up", () => {
    expect(attestationWindowChange(24, "48")).toEqual({ kind: "widen", hours: 48 })
    expect(attestationWindowChange(24, "168")).toEqual({ kind: "widen", hours: 168 })
  })

  it("reports an unchanged window", () => {
    expect(attestationWindowChange(24, "24")).toEqual({ kind: "unchanged" })
  })

  it.each(["", "0", "169", "-1", "1.5", "24h", "1e2", "abc", "  "])("refuses %p", (raw) => {
    const result = attestationWindowChange(24, raw)
    expect(result.kind).toBe("invalid")
  })
})

describe("enrolled device settings card", () => {
  it("links fleet adoption and no longer links an in-console runbook", () => {
    expect(MARKUP).toContain('data-testid="adoption-link"')
    expect(MARKUP).not.toContain("adoption-runbook-link")
    expect(MARKUP).not.toContain("/documentation")
  })

  it("renders an editable attestation window bounded by the schema limits", () => {
    expect(MARKUP).toContain('data-testid="attestation-window-input"')
    expect(MARKUP).toContain("min={ATTESTATION_WINDOW_MIN_HOURS}")
    expect(MARKUP).toContain("max={ATTESTATION_WINDOW_MAX_HOURS}")
    expect(MARKUP).toContain('data-testid="attestation-window-save"')
  })

  it("routes a widening through the owner step-up dialog", () => {
    expect(CARD).toContain('stepUpTarget = "widen"')
  })
})
