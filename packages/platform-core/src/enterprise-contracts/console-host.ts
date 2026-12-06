export type ConsoleLogMeta = Record<string, unknown>

export type ConsoleLogger = {
  readonly error: (message: string, meta?: ConsoleLogMeta) => void
  readonly warn: (message: string, meta?: ConsoleLogMeta) => void
  readonly info: (message: string, meta?: ConsoleLogMeta) => void
}

export type ConsoleAuditSink = (status: number, details: Record<string, unknown>) => Promise<void>
