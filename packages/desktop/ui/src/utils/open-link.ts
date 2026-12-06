export const LINK_OPEN_BLOCKED_REASONS = ["popup_blocked", "open_failed"] as const

export type LinkOpenBlockedReason = (typeof LINK_OPEN_BLOCKED_REASONS)[number]

export type LinkOpenOutcome =
  | { readonly kind: "opened" }
  | { readonly kind: "blocked"; readonly reason: LinkOpenBlockedReason }

export type LinkOpener = (url: string) => Promise<LinkOpenOutcome>

export type WindowOpener = (url: string, target: string) => unknown

export type ShellOpener = (url: string) => unknown

const BLOCKED_MESSAGE_KEYS = {
  popup_blocked: "shared.link.popupBlocked",
  open_failed: "shared.link.failed",
} as const satisfies Record<LinkOpenBlockedReason, string>

export type LinkBlockedMessageKey = (typeof BLOCKED_MESSAGE_KEYS)[LinkOpenBlockedReason]

export function linkBlockedMessageKey(reason: LinkOpenBlockedReason): LinkBlockedMessageKey {
  return BLOCKED_MESSAGE_KEYS[reason]
}

export async function openLinkWithWindowOpener(opener: WindowOpener, url: string): Promise<LinkOpenOutcome> {
  try {
    const handle = opener(url, "_blank")
    if (!handle || isClosedWindow(handle)) return blocked("popup_blocked")
    return { kind: "opened" }
  } catch {
    return blocked("open_failed")
  }
}

export async function openLinkWithShellOpener(opener: ShellOpener, url: string): Promise<LinkOpenOutcome> {
  try {
    await opener(url)
    return { kind: "opened" }
  } catch {
    return blocked("open_failed")
  }
}

export async function settleLinkOpen(open: () => Promise<LinkOpenOutcome>): Promise<LinkOpenOutcome> {
  try {
    return await open()
  } catch {
    return blocked("open_failed")
  }
}

function blocked(reason: LinkOpenBlockedReason): LinkOpenOutcome {
  return { kind: "blocked", reason }
}

function isClosedWindow(handle: unknown): boolean {
  return typeof handle === "object" && handle !== null && "closed" in handle && handle.closed === true
}
