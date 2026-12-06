import { logger } from "#lib/server/server-logger.ts"
import { tenantKeyRingReady } from "#lib/server/tenant-dek.ts"
import { dueRotationIds } from "./lease"
import { runDataKeyRotation, type RotationRunOptions } from "./runner"

export const DATA_KEY_ROTATION_SCHEDULER_INTERVAL_MS = 15_000
const DUE_ROTATIONS_PER_TICK = 10

const state: { intervalId: ReturnType<typeof setInterval> | null; running: boolean } = {
  intervalId: null,
  running: false,
}

function errorNameOf(error: unknown): string {
  return error instanceof Error ? error.name : typeof error
}

export async function resumeDataKeyRotations(options: RotationRunOptions = {}): Promise<number> {
  if (!(await tenantKeyRingReady())) return 0
  const due = await dueRotationIds(DUE_ROTATIONS_PER_TICK)
  const outcomes = await due.reduce<Promise<number>>(async (running, rotationId) => {
    const resumed = await running
    try {
      await runDataKeyRotation(rotationId, options)
      return resumed + 1
    } catch {
      return resumed
    }
  }, Promise.resolve(0))
  return outcomes
}

async function tick(): Promise<void> {
  if (state.running) return
  state.running = true
  try {
    await resumeDataKeyRotations()
  } catch (error) {
    logger.error("data key rotation scheduler tick failed", { errorName: errorNameOf(error) })
  } finally {
    state.running = false
  }
}

export function startDataKeyRotationScheduler(): void {
  if (state.intervalId) return
  void tick()
  state.intervalId = setInterval(() => void tick(), DATA_KEY_ROTATION_SCHEDULER_INTERVAL_MS)
}

export function kickDataKeyRotation(rotationId: string): void {
  void runDataKeyRotation(rotationId).catch((error: unknown) => {
    logger.error("data key rotation run failed", { errorName: errorNameOf(error) })
  })
}
