import { describe, expect, test } from "bun:test"
import {
  isForegroundSessionRefusal,
  refusalNotice,
  refusalNoticeKey,
  replacementNotice,
  withOpenNotice,
  withoutOpenNotice,
  type NoticeTranslate,
} from "./model-notices"
import type { ModelKey, ModelRef } from "./model-availability"

const t: NoticeTranslate = (key, params) => (params ? `${key}:${JSON.stringify(params)}` : key)

const opus: ModelRef = { providerId: "gateway", modelId: "opus", name: "Opus" }
const sonnet: ModelRef = { providerId: "gateway", modelId: "sonnet", name: "Sonnet" }

const offeredOnly =
  (...offered: ModelRef[]) =>
  (key: ModelKey) =>
    offered.find((model) => model.providerId === key.providerId && model.modelId === key.modelId)

describe("replacementNotice", () => {
  test("names the removed and replacement models", () => {
    expect(replacementNotice({ removed: opus, replacement: sonnet }, t)).toEqual({
      description: 'models.gone.replaced:{"removed":"Opus","replacement":"Sonnet"}',
      actions: [{ kind: "choose", label: "models.gone.pick" }],
    })
  })

  test("explains when no replacement is offered", () => {
    expect(replacementNotice({ removed: opus, replacement: undefined }, t)).toEqual({
      description: 'models.gone.noneLeft:{"removed":"Opus"}',
      actions: [],
    })
  })
})

describe("refusalNotice", () => {
  test("offers a one-click switch to the first entitled suggestion the deployment offers", () => {
    const notice = refusalNotice(
      {
        code: "model_not_available",
        suggestions: [
          { providerId: "gateway", modelId: "hidden" },
          { providerId: "gateway", modelId: "sonnet" },
        ],
      },
      { t, resolve: offeredOnly(sonnet) },
    )
    expect(notice).toEqual({
      title: "compose.blocked.model.title",
      description: "compose.blocked.model.body",
      actions: [
        { kind: "switch", label: 'models.gone.use:{"model":"Sonnet"}', model: sonnet },
        { kind: "choose", label: "models.gone.pick" },
      ],
    })
  })

  test("falls back to choosing a model when no suggestion is offered", () => {
    const notice = refusalNotice(
      { code: "model_not_available", suggestions: [{ providerId: "gateway", modelId: "hidden" }] },
      { t, resolve: offeredOnly(opus) },
    )
    expect(notice.actions).toEqual([{ kind: "choose", label: "models.gone.pick" }])
    expect(notice.description).not.toContain("hidden")
  })

  test("explains config_pending without exposing server text", () => {
    expect(refusalNotice({ code: "config_pending" }, { t, resolve: offeredOnly() })).toEqual({
      title: "compose.blocked.config.title",
      description: "compose.blocked.config.body",
      actions: [],
    })
  })

  test("tells the person to reconnect when the offline configuration has expired", () => {
    expect(refusalNotice({ code: "config_offline_expired" }, { t, resolve: offeredOnly() })).toEqual({
      title: "compose.blocked.offline.title",
      description: "compose.blocked.offline.body",
      actions: [],
    })
  })
})

describe("device key refusal notice", () => {
  test("explains a rejected keychain helper signature with its own text", () => {
    expect(
      refusalNotice(
        { code: "device_key_unavailable", reason: "helper_signature_rejected" },
        { t, resolve: offeredOnly() },
      ),
    ).toEqual({
      title: "compose.blocked.deviceKey.title",
      description: "compose.blocked.deviceKey.unsignedHelper",
      actions: [],
    })
  })

  test("gives every reason category its own description", () => {
    const descriptions = (
      ["helper_signature_rejected", "helper_not_found", "helper_untrusted", "unknown"] as const
    ).map(
      (reason) => refusalNotice({ code: "device_key_unavailable", reason }, { t, resolve: offeredOnly() }).description,
    )
    expect(new Set(descriptions).size).toBe(4)
  })
})

describe("isForegroundSessionRefusal", () => {
  test("handles refusals for the session being viewed", () => {
    expect(isForegroundSessionRefusal({ sessionId: "s1", viewedSessionID: "s1", parentId: undefined })).toBe(true)
  })

  test("ignores background sessions so they cannot lock the composer", () => {
    expect(isForegroundSessionRefusal({ sessionId: "s2", viewedSessionID: "s1", parentId: undefined })).toBe(false)
    expect(isForegroundSessionRefusal({ sessionId: "s1", viewedSessionID: undefined, parentId: undefined })).toBe(false)
    expect(isForegroundSessionRefusal({ sessionId: undefined, viewedSessionID: "s1", parentId: undefined })).toBe(false)
  })

  test("ignores subagent sessions", () => {
    expect(isForegroundSessionRefusal({ sessionId: "s1", viewedSessionID: "s1", parentId: "root" })).toBe(false)
  })
})

describe("refusal notice dedupe", () => {
  test("keys a refusal by session and code", () => {
    expect(refusalNoticeKey("s1", "config_pending")).toBe("s1:config_pending")
    expect(refusalNoticeKey(undefined, "model_not_available")).toBe(":model_not_available")
  })

  test("records the open toast for a key and returns the one it replaces", () => {
    const first = withOpenNotice(new Map(), "s1:config_pending", 1)
    expect(first.replaced).toBeUndefined()
    const second = withOpenNotice(first.open, "s1:config_pending", 2)
    expect(second.replaced).toBe(1)
    expect([...second.open]).toEqual([["s1:config_pending", 2]])
    expect([...first.open]).toEqual([["s1:config_pending", 1]])
  })

  test("prunes a dismissed toast only while it is still the open one for its key", () => {
    const open = new Map([["s1:config_pending", 2]])
    expect([...withoutOpenNotice(open, "s1:config_pending", 2)]).toEqual([])
    expect([...withoutOpenNotice(open, "s1:config_pending", 1)]).toEqual([["s1:config_pending", 2]])
    expect([...withoutOpenNotice(open, "other", 2)]).toEqual([["s1:config_pending", 2]])
    expect([...open]).toEqual([["s1:config_pending", 2]])
  })
})
