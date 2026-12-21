import type { SessionUsage, SubAgentRun } from "./harness-types"
import type { EngineFrame, HostToWebviewMessage } from "./protocol"
import { MAX_SUB_AGENT_RUNS, type OpenedSession } from "./protocol-harness"

export const TREE_REFRESH_DELAY_MS = 300

export type WatchLoad = (
  sessionId: string,
) => Promise<{
  runs: SubAgentRun[] | undefined
  usage: SessionUsage | null | undefined
  opened?: OpenedSession
}>

export type WatchPorts = {
  readonly load: WatchLoad
  readonly post: (message: HostToWebviewMessage) => void
  readonly schedule?: (run: () => void, delayMs: number) => () => void
}

const TREE_EVENTS: ReadonlySet<string> = new Set([
  "session.opened",
  "session.changed",
  "session.activity.changed",
  "approval.requested",
  "approval.resolved",
  "question.requested",
  "question.answered",
  "question.dismissed",
  "session.turn.finished",
  "harness.trigger.ran",
  "improvement.progress",
])

const ID_FIELDS = ["sessionId", "rootSessionId", "childSessionId", "parentId", "id"] as const
const NESTED_FIELDS = ["session", "approval", "question", "activity"] as const

function idsOf(value: unknown): string[] {
  if (typeof value !== "object" || value === null) return []
  const fields = new Map(Object.entries(value))
  return ID_FIELDS.map((field) => fields.get(field)).filter((id): id is string => typeof id === "string")
}

export function frameSessionIds(frame: EngineFrame): string[] {
  const data: object = frame.data
  const fields = new Map(Object.entries(data))
  return [...idsOf(data), ...NESTED_FIELDS.flatMap((field) => idsOf(fields.get(field)))]
}

function defaultSchedule(run: () => void, delayMs: number): () => void {
  const timer = setTimeout(run, delayMs)
  return () => clearTimeout(timer)
}

export class SubAgentWatch {
  private sessionId: string | undefined
  private known: ReadonlySet<string> = new Set()
  private generation = 0
  private cancel: (() => void) | undefined

  constructor(private readonly ports: WatchPorts) {}

  open(sessionId: string | undefined): void {
    this.stopTimer()
    this.generation += 1
    this.sessionId = sessionId
    this.known = new Set(sessionId ? [sessionId] : [])
    if (sessionId) void this.refresh()
  }

  refreshSoon(): void {
    if (!this.sessionId || this.cancel) return
    const schedule = this.ports.schedule ?? defaultSchedule
    this.cancel = schedule(() => {
      this.cancel = undefined
      void this.refresh()
    }, TREE_REFRESH_DELAY_MS)
  }

  onFrame(frame: EngineFrame): void {
    if (!this.sessionId || !TREE_EVENTS.has(frame.event)) return
    if (frameSessionIds(frame).some((id) => this.known.has(id))) this.refreshSoon()
  }

  dispose(): void {
    this.stopTimer()
    this.generation += 1
    this.sessionId = undefined
  }

  private stopTimer(): void {
    this.cancel?.()
    this.cancel = undefined
  }

  private async refresh(): Promise<void> {
    const sessionId = this.sessionId
    if (!sessionId) return
    const generation = ++this.generation
    const { runs, usage, opened } = await this.ports
      .load(sessionId)
      .catch(() => ({ runs: undefined, usage: undefined, opened: undefined }))
    if (generation !== this.generation || sessionId !== this.sessionId) return
    const kept = runs?.slice(-MAX_SUB_AGENT_RUNS)
    if (kept) this.known = new Set([sessionId, ...kept.map((run) => run.sessionId)])
    this.ports.post({
      type: "session.agents.loaded",
      sessionId,
      ...(kept ? { runs: kept } : {}),
      ...(usage !== undefined ? { usage } : {}),
      ...(opened ? { opened } : {}),
    })
  }
}
