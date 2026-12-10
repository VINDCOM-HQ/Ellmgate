import type { ComposerSendBlock } from "./composer-folder"

export const SEND_BLOCKED_STATUS_ID = "prompt-send-blocked"

export function SendBlockedStatus(props: { message: string | undefined }) {
  return (
    <div
      id={SEND_BLOCKED_STATUS_ID}
      data-slot="prompt-send-blocked"
      role="status"
      classList={{
        "type-body-sm text-muted-foreground": true,
        "px-3 pt-1": !!props.message,
      }}
    >
      {props.message ?? ""}
    </div>
  )
}

type SendBlockedKey = "compose.wait.loading" | "compose.wait.pending" | "compose.wait.folder"

const SEND_BLOCKED_KEYS: Record<ComposerSendBlock, SendBlockedKey> = {
  config_loading: "compose.wait.loading",
  config_pending: "compose.wait.pending",
  folder_resolving: "compose.wait.folder",
}

export function sendBlockedText(
  reason: ComposerSendBlock | undefined,
  t: (key: SendBlockedKey) => string,
): string | undefined {
  if (!reason) return undefined
  return t(SEND_BLOCKED_KEYS[reason])
}
