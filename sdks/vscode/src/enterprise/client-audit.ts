import { fetchEngine } from "../panel/engine-fetch"
import { zClientAuditEventBatch, zClientAuditKind } from "@ellmgate-ai/sdk/engine-zod"
import type { z } from "zod"
import type { AgentConnection } from "../panel/agent-server"
import { engineHeadersWithoutWorkspace, engineUrl } from "../panel/engine-v1"

export namespace ClientAudit {
  export type Kind = z.infer<typeof zClientAuditKind>
  export type Batch = z.infer<typeof zClientAuditEventBatch>
  export type Event = Batch["events"][number]

  export const PATH = "/audit-events"
  export const MAX_QUEUED = 256
  export const MAX_BATCH = 20
  export const MAX_ATTEMPTS = 5
  const FIRST_RETRY_MS = 2_000
  const MAX_RETRY_MS = 60_000
  const REASON = /^[a-z][a-z0-9_]{0,63}$/

  export type Delivery = "delivered" | "retry" | "refused"
  export type Send = (connection: AgentConnection, batch: Batch) => Promise<number | null>
  export type Wait = (ms: number) => Promise<void>

  export function event(kind: Kind, reason: string | undefined, now: Date = new Date()): Event {
    const occurredAt = now.toISOString()
    return reason !== undefined && REASON.test(reason) ? { kind, occurredAt, reason } : { kind, occurredAt }
  }

  export function classify(status: number | null): Delivery {
    if (status === 202) return "delivered"
    if (status === null || status === 408 || status === 429) return "retry"
    return status >= 400 && status < 500 ? "refused" : "retry"
  }

  export function retryDelay(attempt: number): number {
    return Math.min(FIRST_RETRY_MS * 2 ** Math.max(attempt - 1, 0), MAX_RETRY_MS)
  }

  export const sendBatch: Send = async (connection, batch) => {
    const response = await fetchEngine(engineUrl(connection, PATH), {
      method: "POST",
      headers: engineHeadersWithoutWorkspace(connection, {
        Accept: "application/json",
        "Content-Type": "application/json",
      }),
      body: JSON.stringify(zClientAuditEventBatch.parse(batch)),
      dispatcher: connection.dispatcher,
    }).catch(() => null)
    return response ? response.status : null
  }

  const sleep: Wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

  export class Outbox {
    private queued: readonly Event[] = []
    private connection: (() => Promise<AgentConnection>) | null = null
    private flushing: Promise<void> = Promise.resolve()

    constructor(
      private readonly send: Send = sendBatch,
      private readonly wait: Wait = sleep,
    ) {}

    pending(): readonly Event[] {
      return this.queued
    }

    record(kind: Kind, reason?: string, now: Date = new Date()): void {
      this.queued = [...this.queued, event(kind, reason, now)].slice(-MAX_QUEUED)
      void this.flush()
    }

    bind(connection: () => Promise<AgentConnection>): void {
      this.connection = connection
      void this.flush()
    }

    flush(): Promise<void> {
      this.flushing = this.flushing.then(
        () => this.drain(),
        () => this.drain(),
      )
      return this.flushing
    }

    private async drain(): Promise<void> {
      const connect = this.connection
      if (!connect) return
      while (this.queued.length > 0) {
        const batch = { events: this.queued.slice(0, MAX_BATCH) }
        this.queued = this.queued.slice(batch.events.length)
        await this.deliver(connect, batch)
      }
    }

    private async deliver(connect: () => Promise<AgentConnection>, batch: Batch): Promise<void> {
      for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
        const connection = await connect().catch(() => null)
        const status = connection ? await this.send(connection, batch).catch(() => null) : null
        const delivery = classify(status)
        if (delivery !== "retry") return
        await this.wait(retryDelay(attempt))
      }
    }
  }

  export const outbox = new Outbox()

  export function record(kind: Kind, reason?: string): void {
    outbox.record(kind, reason)
  }
}
