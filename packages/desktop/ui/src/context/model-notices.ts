import type { dict } from "@/i18n/en"
import type { ModelKey, ModelRef, ModelReplacement } from "./model-availability"
import type { DeviceKeyReason, NoticeRefusal, TurnRefusal } from "./turn-refusal"

export type NoticeKey = keyof typeof dict

export type NoticeTranslate = (key: NoticeKey, params?: Record<string, string>) => string

export type NoticeAction = { kind: "choose"; label: string } | { kind: "switch"; label: string; model: ModelRef }

export type ModelNotice = { title?: string; description: string; actions: NoticeAction[] }

const DEVICE_KEY_DESCRIPTIONS: Record<DeviceKeyReason, NoticeKey> = {
  helper_signature_rejected: "compose.blocked.deviceKey.unsignedHelper",
  helper_not_found: "compose.blocked.deviceKey.missingHelper",
  helper_untrusted: "compose.blocked.deviceKey.unsafeHelper",
  unknown: "compose.blocked.deviceKey.unknown",
}

const chooseAction = (t: NoticeTranslate): NoticeAction => ({ kind: "choose", label: t("models.gone.pick") })

export function replacementNotice(event: ModelReplacement, t: NoticeTranslate): ModelNotice {
  if (!event.replacement) {
    return { description: t("models.gone.noneLeft", { removed: event.removed.name }), actions: [] }
  }
  return {
    description: t("models.gone.replaced", {
      removed: event.removed.name,
      replacement: event.replacement.name,
    }),
    actions: [chooseAction(t)],
  }
}

export function refusalNotice(
  refusal: NoticeRefusal,
  input: { t: NoticeTranslate; resolve: (key: ModelKey) => ModelRef | undefined },
): ModelNotice {
  const { t } = input
  if (refusal.code === "device_key_unavailable") {
    return {
      title: t("compose.blocked.deviceKey.title"),
      description: t(DEVICE_KEY_DESCRIPTIONS[refusal.reason]),
      actions: [],
    }
  }
  if (refusal.code === "config_offline_expired") {
    return {
      title: t("compose.blocked.offline.title"),
      description: t("compose.blocked.offline.body"),
      actions: [],
    }
  }
  if (refusal.code === "config_pending") {
    return {
      title: t("compose.blocked.config.title"),
      description: t("compose.blocked.config.body"),
      actions: [],
    }
  }
  const offered = refusal.suggestions
    .map((suggestion) => input.resolve(suggestion))
    .find((model): model is ModelRef => !!model)
  const switchAction: NoticeAction[] = offered
    ? [{ kind: "switch", label: t("models.gone.use", { model: offered.name }), model: offered }]
    : []
  return {
    title: t("compose.blocked.model.title"),
    description: t("compose.blocked.model.body"),
    actions: [...switchAction, chooseAction(t)],
  }
}

export function isForegroundSessionRefusal(input: {
  sessionId: string | undefined
  viewedSessionID: string | undefined
  parentId: string | undefined
}): boolean {
  if (!input.sessionId || !input.viewedSessionID) return false
  if (input.parentId) return false
  return input.sessionId === input.viewedSessionID
}

export function refusalNoticeKey(sessionId: string | undefined, code: TurnRefusal["code"]): string {
  return `${sessionId ?? ""}:${code}`
}

export function withOpenNotice<Id>(
  open: ReadonlyMap<string, Id>,
  key: string,
  id: Id,
): { open: ReadonlyMap<string, Id>; replaced: Id | undefined } {
  return { open: new Map([...open, [key, id]]), replaced: open.get(key) }
}

export function withoutOpenNotice<Id>(open: ReadonlyMap<string, Id>, key: string, id: Id): ReadonlyMap<string, Id> {
  if (open.get(key) !== id) return open
  return new Map([...open].filter(([entry]) => entry !== key))
}
