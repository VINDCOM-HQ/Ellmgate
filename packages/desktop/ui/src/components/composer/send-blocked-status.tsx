import type { SendBlock } from "@/context/send-gate"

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

export function sendBlockedText(
  reason: SendBlock | undefined,
  t: (key: "compose.wait.loading" | "compose.wait.pending") => string,
): string | undefined {
  if (!reason) return undefined
  return t(reason === "config_loading" ? "compose.wait.loading" : "compose.wait.pending")
}
