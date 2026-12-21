import type { AgentBridge } from "./agent-bridge"
import { IMPROVEMENT_UNAVAILABLE } from "./agent-bridge"
import { EngineRefusalError } from "./engine-v1"
import { HarnessClient, type AgentSession } from "./harness-client"
import type { EngineFrame, HostToWebviewMessage, WebviewToHostMessage } from "./protocol"
import { MAX_LESSONS, MAX_TRIGGER_RESULTS, type OpenedSession } from "./protocol-harness"
import { SubAgentWatch, type WatchPorts } from "./sub-agent-watch"
import { WaitingNotifier } from "./waiting-notifier"

export type HarnessBridge = Pick<AgentBridge, "startImprovement" | "engineRequest">

export type HarnessPanelPorts = {
  readonly bridge: () => HarnessBridge | undefined
  readonly post: (message: HostToWebviewMessage) => void
  readonly focused: () => boolean
  readonly notify: (text: string) => void
  readonly schedule?: WatchPorts["schedule"]
}

type ImprovementStart = Extract<WebviewToHostMessage, { type: "improvement.start" }>
type LessonMessage = Extract<
  WebviewToHostMessage,
  { type: "lesson.decide" | "lessons.load" | "lesson.delete" | "lessons.clear" }
>

const MAX_PARENT_TITLES = 32

export class HarnessPanel {
  private readonly watch: SubAgentWatch
  private readonly waits: WaitingNotifier
  private readonly deciding = new Set<string>()
  private triggerSession: string | undefined
  private triggerGeneration = 0
  private parentTitles: ReadonlyMap<string, string> = new Map()

  constructor(private readonly ports: HarnessPanelPorts) {
    this.watch = new SubAgentWatch({
      load: (sessionId) => this.loadTree(sessionId),
      post: ports.post,
      schedule: ports.schedule,
    })
    this.waits = new WaitingNotifier({ focused: ports.focused, notify: ports.notify })
  }

  open(sessionId: string | undefined): void {
    this.watch.open(sessionId)
    this.triggerSession = sessionId
    void this.loadTriggerResults()
  }

  refresh(): void {
    this.watch.refreshSoon()
    void this.loadTriggerResults()
  }

  onFrame(frame: EngineFrame, openSessionId: string | undefined): void {
    if (frame.event === "session.changed" && this.parentTitles.has(frame.data.session.id)) {
      this.rememberTitle(frame.data.session.id, frame.data.session.title)
    }
    this.watch.onFrame(frame)
    this.waits.onFrame(frame, openSessionId)
  }

  async startImprovement(bridge: HarnessBridge, message: ImprovementStart): Promise<void> {
    try {
      await bridge.startImprovement(message.text, message.context, message.agent, message.attachments)
    } catch (error) {
      if (!(error instanceof EngineRefusalError) || error.code !== IMPROVEMENT_UNAVAILABLE) throw error
      this.ports.post({ type: "panel.operation.failed", code: "improvement_unavailable" })
    }
  }

  async handle(message: LessonMessage): Promise<void> {
    const client = this.client()
    if (!client) {
      this.ports.post({ type: "panel.operation.failed", code: "lessons_failed" })
      return
    }
    switch (message.type) {
      case "lesson.decide":
        await this.decide(client, message.lessonId, message.decision)
        return
      case "lessons.load":
        await this.postLessons(client)
        return
      case "lesson.delete":
        await this.change(client, () => client.deleteLesson(message.lessonId))
        return
      case "lessons.clear":
        await this.change(client, () => client.clearLessons())
        return
    }
  }

  dispose(): void {
    this.watch.dispose()
    this.triggerSession = undefined
    this.triggerGeneration += 1
    this.parentTitles = new Map()
  }

  private async loadTriggerResults(): Promise<void> {
    const sessionId = this.triggerSession
    const generation = ++this.triggerGeneration
    const client = sessionId ? this.client() : undefined
    if (!sessionId || !client) return
    const results = await client.triggerResults(sessionId).catch(() => undefined)
    if (!results || generation !== this.triggerGeneration) return
    this.ports.post({ type: "trigger.results.loaded", sessionId, results: results.slice(-MAX_TRIGGER_RESULTS) })
  }

  private client(): HarnessClient | undefined {
    const bridge = this.ports.bridge()
    return bridge ? new HarnessClient((pathname, init) => bridge.engineRequest(pathname, init)) : undefined
  }

  private async loadTree(sessionId: string) {
    const client = this.client()
    if (!client) return { runs: undefined, usage: undefined }
    const [runs, session] = await Promise.all([
      client.subAgents(sessionId).catch(() => undefined),
      client.session(sessionId).catch(() => undefined),
    ])
    if (!session) return { runs, usage: undefined }
    const opened = await this.openedSession(client, session)
    return { runs, usage: session.usage ?? null, opened }
  }

  private async openedSession(client: HarnessClient, session: AgentSession): Promise<OpenedSession> {
    const { id, title, parentId } = session
    if (!parentId) return { id, title }
    const parentTitle = this.parentTitles.get(parentId) ?? (await this.loadParentTitle(client, parentId))
    return parentTitle === undefined ? { id, title, parentId } : { id, title, parentId, parentTitle }
  }

  private async loadParentTitle(client: HarnessClient, parentId: string): Promise<string | undefined> {
    const parent = await client.session(parentId).catch(() => undefined)
    if (parent) this.rememberTitle(parentId, parent.title)
    return parent?.title
  }

  private rememberTitle(sessionId: string, title: string): void {
    const others = [...this.parentTitles].filter(([id]) => id !== sessionId)
    this.parentTitles = new Map([...others, [sessionId, title] as const].slice(-MAX_PARENT_TITLES))
  }

  private async decide(client: HarnessClient, lessonId: string, decision: "keep" | "discard"): Promise<void> {
    if (this.deciding.has(lessonId)) return
    this.deciding.add(lessonId)
    try {
      const done = decision === "keep" ? client.keepLesson(lessonId) : client.discardLesson(lessonId)
      const success = await done.catch(() => false)
      this.ports.post({ type: "lesson.decision.finished", lessonId, decision, success })
    } finally {
      this.deciding.delete(lessonId)
    }
  }

  private async change(client: HarnessClient, run: () => Promise<boolean>): Promise<void> {
    const success = await run().catch(() => false)
    if (!success) this.ports.post({ type: "panel.operation.failed", code: "lessons_failed" })
    await this.postLessons(client)
  }

  private async postLessons(client: HarnessClient): Promise<void> {
    const lessons = await client.lessons().catch(() => undefined)
    if (!lessons) {
      this.ports.post({ type: "panel.operation.failed", code: "lessons_failed" })
      return
    }
    this.ports.post({ type: "lessons.loaded", lessons: lessons.slice(0, MAX_LESSONS) })
  }
}
