import type { IconName } from "../display/icon-set"

export type ToastTone = "neutral" | "success" | "warning" | "error" | "loading"

export type ToastAction = {
  label: string
  onClick: (() => void) | "dismiss"
}

export type ToastOptions = {
  title?: string
  description?: string
  glyph?: IconName
  tone?: ToastTone
  duration?: number
  sticky?: boolean
  actions?: ToastAction[]
  onDismiss?(): void
}

export const DEFAULT_TOAST_DURATION_MS = 5000
export const ERROR_TOAST_DURATION_MS = 8000
export const LEDGER_GRACE_MS = 30_000

const GLYPH_BY_TONE: Readonly<Record<Exclude<ToastTone, "loading">, IconName>> = {
  neutral: "circle-info",
  success: "circle-check",
  warning: "triangle-alert",
  error: "circle-alert",
}

const KEY_SEPARATOR = "\u001f"

export function isTransientToast(notice: ToastOptions): boolean {
  if (notice.sticky || notice.onDismiss || notice.tone === "loading") return false
  return (notice.actions ?? []).length === 0
}

export function toastKey(notice: ToastOptions): string {
  return [notice.tone ?? "neutral", notice.title ?? "", notice.description ?? ""].join(KEY_SEPARATOR)
}

export function glyphForToast(notice: ToastOptions): IconName | undefined {
  if (notice.glyph) return notice.glyph
  const tone = notice.tone ?? "neutral"
  return tone === "loading" ? undefined : GLYPH_BY_TONE[tone]
}

export function toastDuration(notice: ToastOptions): number {
  if (notice.duration !== undefined) return notice.duration
  return notice.tone === "error" ? ERROR_TOAST_DURATION_MS : DEFAULT_TOAST_DURATION_MS
}

export function ledgerExpiry(notice: ToastOptions, now: number): number {
  return now + toastDuration(notice) + LEDGER_GRACE_MS
}

type LedgerEntry = Readonly<{ id: number; bump: () => void; expiresAt: number }>

export function createToastLedger() {
  const entries = new Map<string, LedgerEntry>()
  const holds = new Set<symbol>()

  const sweep = (now: number) => {
    const expired = [...entries].filter(([, entry]) => entry.expiresAt <= now).map(([key]) => key)
    expired.forEach((key) => entries.delete(key))
  }

  const track = (key: string, id: number, bump: () => void, expiresAt: number) => {
    entries.set(key, { id, bump, expiresAt })
  }

  const repeat = (key: string, now: number): number | undefined => {
    sweep(now)
    const entry = entries.get(key)
    if (!entry) return undefined
    entry.bump()
    return entry.id
  }

  const forget = (key: string, id: number) => {
    if (entries.get(key)?.id === id) entries.delete(key)
  }

  const drain = (now: number) => {
    sweep(now)
    const ids = [...entries.values()].map((entry) => entry.id)
    entries.clear()
    return ids
  }

  const hold = () => {
    const token = Symbol("toast-hold")
    holds.add(token)
    return () => {
      holds.delete(token)
    }
  }

  const held = (notice: ToastOptions) => holds.size > 0 && notice.tone === "error" && isTransientToast(notice)

  return { track, repeat, forget, drain, hold, held }
}
