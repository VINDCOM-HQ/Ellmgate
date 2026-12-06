import { createClientLog, type ClientLog, type ClientLogFields } from "@/utils/client-log"

const RING: string[] = []
const MAX_LINES = 200

const consoleLog: ClientLog = createClientLog({ scope: "ellmgate-auth", dev: import.meta.env.DEV === true })

function remember(line: string): void {
  RING.push(line)
  if (RING.length > MAX_LINES) RING.shift()
}

export const authDebug = {
  debug: (message: string, fields?: ClientLogFields) => remember(consoleLog.debug(message, fields)),
  info: (message: string, fields?: ClientLogFields) => remember(consoleLog.info(message, fields)),
  warn: (message: string, fields?: ClientLogFields) => remember(consoleLog.warn(message, fields)),
  error: (message: string, fields?: ClientLogFields) => remember(consoleLog.error(message, fields)),
}

export function getAuthDebugLog(): string {
  return RING.join("\n")
}

export function clearAuthDebugLog(): void {
  RING.length = 0
}
