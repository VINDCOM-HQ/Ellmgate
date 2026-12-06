import { createEffect, type Accessor } from "solid-js"
import { toBase64Url } from "@ellmgate-ai/util/base64url"
import type { AgentSession } from "@ellmgate-ai/sdk"
import { beginNavTiming } from "@/utils/nav-timing"
import { DEFAULT_KEYBINDS } from "@/context/actions/default-keybinds"
import { idleWarmup, neighbourWarmup, stepTarget, unseenTarget, type PrefetchPriority } from "./session-navigation"

type CyclerDeps = {
  sessions: Accessor<AgentSession[]>
  activeId: Accessor<string | undefined>
  prefetch: (session: AgentSession, priority?: PrefetchPriority) => void
  open: (session: AgentSession) => void
  unseenCount: (sessionId: string) => number
}

const TRIGGERS = {
  plain: { forward: DEFAULT_KEYBINDS["chat:next"], backward: DEFAULT_KEYBINDS["chat:prev"] },
  unseen: { forward: DEFAULT_KEYBINDS["chat:next-unread"], backward: DEFAULT_KEYBINDS["chat:prev-unread"] },
} as const

export function createSessionCycler(deps: CyclerDeps) {
  const activeIndex = (sessions: AgentSession[]) => {
    const id = deps.activeId()
    return id ? sessions.findIndex((session) => session.id === id) : -1
  }

  createEffect(() => {
    const sessions = deps.sessions()
    const id = deps.activeId()
    const targets = idleWarmup(sessions.length, id ? sessions.findIndex((session) => session.id === id) : undefined)
    targets.map((index) => sessions[index]).forEach((session) => session && deps.prefetch(session))
  })

  const land = (sessions: AgentSession[], index: number, offset: number, mode: keyof typeof TRIGGERS) => {
    const session = sessions[index]
    if (!session) return
    neighbourWarmup(sessions.length, index, offset).forEach((step) => {
      const neighbour = sessions[step.index]
      if (neighbour) deps.prefetch(neighbour, step.priority)
    })
    if (import.meta.env.DEV) {
      beginNavTiming({
        dir: toBase64Url(session.workspacePath),
        from: deps.activeId(),
        to: session.id,
        trigger: offset > 0 ? TRIGGERS[mode].forward : TRIGGERS[mode].backward,
      })
    }
    deps.open(session)
  }

  const step = (offset: number) => {
    const sessions = deps.sessions()
    const index = stepTarget(sessions.length, activeIndex(sessions), offset)
    if (index !== undefined) land(sessions, index, offset, "plain")
  }

  const stepUnseen = (offset: number) => {
    const sessions = deps.sessions()
    const isUnseen = (index: number) => {
      const session = sessions[index]
      return !!session && deps.unseenCount(session.id) > 0
    }
    const index = unseenTarget(sessions.length, activeIndex(sessions), offset, isUnseen)
    if (index === undefined) return
    const session = sessions[index]
    if (session) deps.prefetch(session, "high")
    land(sessions, index, offset, "unseen")
  }

  return { step, stepUnseen }
}
