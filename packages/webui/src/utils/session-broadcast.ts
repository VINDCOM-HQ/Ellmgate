import { z } from "zod"

const CHANNEL_NAME = "ellmgate:webui:sessions"

export const SessionBroadcastKind = z.enum(["session.list.changed", "folder.list.changed"])
export type SessionBroadcastKind = z.infer<typeof SessionBroadcastKind>

const Envelope = { scope: z.string().min(1), origin: z.string().min(1) }

export const SessionBroadcastMessage = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("session.list.changed"), ...Envelope }),
  z.strictObject({ kind: z.literal("folder.list.changed"), ...Envelope }),
])
export type SessionBroadcastMessage = z.infer<typeof SessionBroadcastMessage>

export type SessionBroadcastHandlers = Partial<Record<SessionBroadcastKind, () => void>>

export type SessionBroadcast = {
  notify(kind: SessionBroadcastKind): void
  listen(handlers: SessionBroadcastHandlers): () => void
  close(): void
}

const inertBroadcast: SessionBroadcast = {
  notify() {},
  listen() {
    return () => {}
  },
  close() {},
}

function hasBroadcastChannel(): boolean {
  return typeof globalThis !== "undefined" && typeof globalThis.BroadcastChannel === "function"
}

export function createSessionBroadcast(scope: string): SessionBroadcast {
  if (!hasBroadcastChannel()) return inertBroadcast

  const origin = crypto.randomUUID()
  const channel = new BroadcastChannel(CHANNEL_NAME)

  return {
    notify(kind) {
      const message: SessionBroadcastMessage = { kind, scope, origin }
      try {
        channel.postMessage(message)
      } catch {}
    },
    listen(handlers) {
      const handler = (ev: MessageEvent<unknown>) => {
        const parsed = SessionBroadcastMessage.safeParse(ev.data)
        if (!parsed.success) return
        if (parsed.data.scope !== scope || parsed.data.origin === origin) return
        handlers[parsed.data.kind]?.()
      }
      channel.addEventListener("message", handler)
      return () => channel.removeEventListener("message", handler)
    },
    close() {
      try {
        channel.close()
      } catch {}
    },
  }
}
