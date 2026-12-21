import { describe, expect, it } from "bun:test"
import {
  ACTIVATE_ENTERPRISE_LABEL,
  EDITION_LIMITS,
  EditionLimitUsage,
  LICENSE_ACTIVATION_HREF,
  PAUSED_OVER_LIMIT,
  allowsAdding,
  atLimit,
  editionLimitView,
  editionOf,
  importRefusalMessage,
  limitOf,
  limitReachedLine,
  pausedIds,
  pausedLabel,
  pausedReason,
  refusalMessage,
  usageLabel,
} from "./edition-limits"

const item = (id: string, createdAt: string) => ({ id, createdAt })
const ID = (n: number) => `00000000-0000-4000-8000-00000000000${n}`

describe("edition limits", () => {
  it("caps Community at 3 models, 2 custom personas and 5 policies, and leaves Enterprise unlimited", () => {
    expect(EDITION_LIMITS.community).toEqual({ models: 3, customPersonas: 2, policies: 5 })
    expect(EDITION_LIMITS.enterprise).toEqual({ models: null, customPersonas: null, policies: null })
    expect(limitOf("community", "models")).toBe(3)
    expect(limitOf("enterprise", "policies")).toBeNull()
  })

  it("pauses extra models and personas but never policies", () => {
    expect(PAUSED_OVER_LIMIT).toEqual({ models: true, customPersonas: true, policies: false })
  })

  it("treats only an active or grace-period Enterprise licence as Enterprise", () => {
    expect(editionOf({ licensed: true, tier: "enterprise" })).toBe("enterprise")
    expect(editionOf({ licensed: false, tier: "enterprise" })).toBe("community")
    expect(editionOf({ licensed: true, tier: "community" })).toBe("community")
    expect(editionOf({ licensed: false, tier: "community" })).toBe("community")
  })

  it("allows adding up to the limit and never past it", () => {
    expect(allowsAdding(3, 2, 1)).toBe(true)
    expect(allowsAdding(3, 3, 1)).toBe(false)
    expect(allowsAdding(3, 5, 1)).toBe(false)
    expect(allowsAdding(3, 5, 0)).toBe(true)
    expect(allowsAdding(5, 0, 6)).toBe(false)
    expect(allowsAdding(null, 500, 10)).toBe(true)
    expect(atLimit(3, 3)).toBe(true)
    expect(atLimit(3, 2)).toBe(false)
    expect(atLimit(null, 99)).toBe(false)
  })
})

describe("pausedIds", () => {
  it("keeps every item at or under the limit", () => {
    expect([...pausedIds([item(ID(1), "2026-01-01")], 3)]).toEqual([])
    expect([...pausedIds([item(ID(1), "2026-01-01"), item(ID(2), "2026-01-02")], null)]).toEqual([])
  })

  it("keeps the oldest by creation time and pauses the newest", () => {
    const items = [
      item(ID(4), "2026-04-01T00:00:00Z"),
      item(ID(1), "2026-01-01T00:00:00Z"),
      item(ID(3), "2026-03-01T00:00:00Z"),
      item(ID(2), "2026-02-01T00:00:00Z"),
    ]
    expect([...pausedIds(items, 3)]).toEqual([ID(4)])
    expect([...pausedIds(items, 2)].sort()).toEqual([ID(3), ID(4)])
  })

  it("breaks a creation-time tie by id", () => {
    const items = [item(ID(3), "2026-01-01"), item(ID(1), "2026-01-01"), item(ID(2), "2026-01-01")]
    expect([...pausedIds(items, 2)]).toEqual([ID(3)])
  })

  it("accepts Date values", () => {
    const items = [
      { id: ID(2), createdAt: new Date("2026-02-01") },
      { id: ID(1), createdAt: new Date("2026-01-01") },
    ]
    expect([...pausedIds(items, 1)]).toEqual([ID(2)])
  })

  it("keeps pinned items first, even when they are the newest", () => {
    const items = [item(ID(1), "2026-01-01"), item(ID(2), "2026-02-01"), item(ID(3), "2026-03-01")]
    expect([...pausedIds(items, 2, [ID(3)])]).toEqual([ID(2)])
    expect([...pausedIds(items, 2, [ID(3), ID(2)])]).toEqual([ID(1)])
  })

  it("ignores pins that are not in the list and duplicate pins", () => {
    const items = [item(ID(1), "2026-01-01"), item(ID(2), "2026-02-01"), item(ID(3), "2026-03-01")]
    expect([...pausedIds(items, 2, [ID(9), ID(3), ID(3)])]).toEqual([ID(2)])
  })
})

describe("edition limit copy", () => {
  it("states usage, the limit and the paused state in plain words", () => {
    expect(usageLabel("models", 2, 3)).toBe("2 of 3 models")
    expect(usageLabel("customPersonas", 1, 2)).toBe("1 of 2 custom personas")
    expect(usageLabel("policies", 5, 5)).toBe("5 of 5 policies")
    expect(pausedLabel("models", 3)).toBe("Paused: over the Community limit of 3 models")
    expect(pausedReason("customPersonas", 2)).toBe("Over the Community limit of 2 custom personas")
    expect(limitReachedLine("policies", 5)).toBe(
      "Community Edition includes up to 5 policies. Every existing one stays enforced.",
    )
    expect(limitReachedLine("models", 3)).toBe("Community Edition includes up to 3 models.")
    expect(ACTIVATE_ENTERPRISE_LABEL).toBe("Activate Enterprise to add more")
    expect(refusalMessage("customPersonas", 2)).toBe(
      "Community Edition allows up to 2 custom personas. Remove one, or activate Enterprise to add more.",
    )
    expect(importRefusalMessage("policies", 5)).toContain("limit of 5 policies")
    expect(LICENSE_ACTIVATION_HREF).toBe("/license#license-activation")
  })
})

describe("editionLimitView", () => {
  const usage = (count: number, limit: number | null) =>
    EditionLimitUsage.parse({
      edition: limit === null ? "enterprise" : "community",
      resource: "models",
      limit,
      count,
      pausedIds: [],
    })

  it("shows nothing in Enterprise", () => {
    expect(editionLimitView(usage(40, null))).toEqual({ usage: null, addLocked: false, lockedLine: null })
    expect(editionLimitView(null)).toEqual({ usage: null, addLocked: false, lockedLine: null })
  })

  it("shows usage under the limit with Add open", () => {
    expect(editionLimitView(usage(2, 3))).toEqual({ usage: "2 of 3 models", addLocked: false, lockedLine: null })
  })

  it("locks Add at and over the limit with one line", () => {
    expect(editionLimitView(usage(3, 3)).addLocked).toBe(true)
    expect(editionLimitView(usage(4, 3))).toEqual({
      usage: "4 of 3 models",
      addLocked: true,
      lockedLine: "Community Edition includes up to 3 models.",
    })
  })

  it("rejects a malformed usage payload", () => {
    expect(
      EditionLimitUsage.safeParse({ edition: "pro", resource: "models", limit: 3, count: 1, pausedIds: [] }).success,
    ).toBe(false)
    expect(
      EditionLimitUsage.safeParse({ edition: "community", resource: "models", limit: 3, count: -1, pausedIds: [] })
        .success,
    ).toBe(false)
  })
})
