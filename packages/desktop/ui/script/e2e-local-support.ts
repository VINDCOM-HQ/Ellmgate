export type HealthProbe = {
  url: string
  deadlineMs: number
  intervalMs: number
  exitCode: () => number | null
  fetcher?: (url: string) => Promise<{ ok: boolean }>
  now?: () => number
}

const describeError = (error: unknown) => (error instanceof Error ? error.message : String(error))

export function reservePorts(count: number): number[] {
  const listeners = Array.from({ length: count }, () =>
    Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data: () => undefined } }),
  )
  const ports = listeners.map((listener) => listener.port)
  listeners.forEach((listener) => listener.stop(true))
  return ports
}

type ProbeOutcome = { healthy: boolean; error?: string }

async function probeOnce(fetcher: NonNullable<HealthProbe["fetcher"]>, url: string): Promise<ProbeOutcome> {
  try {
    const response = await fetcher(url)
    return { healthy: response.ok }
  } catch (error) {
    return { healthy: false, error: describeError(error) }
  }
}

export async function waitUntilHealthy(probe: HealthProbe): Promise<void> {
  const fetcher = probe.fetcher ?? ((url: string) => fetch(url))
  const now = probe.now ?? Date.now
  const giveUpAt = now() + probe.deadlineMs
  const seen = { lastError: undefined as string | undefined }
  while (now() < giveUpAt) {
    const exitCode = probe.exitCode()
    if (exitCode !== null) throw new Error(`ellmgate-engine exited with code ${exitCode} during startup`)
    const outcome = await probeOnce(fetcher, probe.url)
    if (outcome.healthy) return
    seen.lastError = outcome.error ?? seen.lastError
    await Bun.sleep(probe.intervalMs)
  }
  const suffix = seen.lastError ? ` (last error: ${seen.lastError})` : ""
  throw new Error(`Timed out waiting for engine health: ${probe.url}${suffix}`)
}

export function passthroughArgs(argv: readonly string[]): string[] {
  const forwarded = argv.slice(2)
  return forwarded[0] === "--" ? forwarded.slice(1) : forwarded
}

export function definedEnvironment(source: Record<string, string | undefined>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(source).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
  )
}

export type SnapshotStorePort = {
  firstMessageId: () => Promise<string | undefined>
  createCheckpoint: (messageId: string) => Promise<string | undefined>
  deleteCheckpoint: (checkpointId: string) => Promise<void>
}

export async function warmSnapshotStore(port: SnapshotStorePort): Promise<boolean> {
  const messageId = await port.firstMessageId()
  if (!messageId) throw new Error("the seeded session has no message to anchor the snapshot warm-up")
  const checkpointId = await port.createCheckpoint(messageId)
  if (!checkpointId) return false
  await port.deleteCheckpoint(checkpointId)
  return true
}
