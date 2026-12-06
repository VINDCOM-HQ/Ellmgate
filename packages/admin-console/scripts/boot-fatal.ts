import { bootLogger } from "./boot-logger"

export interface FatalProcess {
  on(event: "uncaughtException" | "unhandledRejection", listener: (error: unknown) => void): unknown
  exit(code: number): void
}

export interface FatalLogger {
  error(message: string, context?: Record<string, unknown>): void
}

function reportAndExit(kind: string, error: unknown, proc: FatalProcess, log: FatalLogger): void {
  try {
    log.error(`fatal: ${kind}`, { error })
  } catch {
    proc.exit(1)
    return
  }
  proc.exit(1)
}

export function installFatalHandlers(proc: FatalProcess = process, log: FatalLogger = bootLogger): void {
  proc.on("uncaughtException", (error) => reportAndExit("uncaught exception", error, proc, log))
  proc.on("unhandledRejection", (error) => reportAndExit("unhandled rejection", error, proc, log))
}
