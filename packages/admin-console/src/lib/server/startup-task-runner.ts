export interface StartupTask {
  readonly name: string
  readonly run: () => Promise<unknown>
}

export type StartupFailureLogger = (message: string, context: Record<string, unknown>) => void

export async function runIsolatedTasks(tasks: readonly StartupTask[], logFailure: StartupFailureLogger): Promise<void> {
  for (const task of tasks) {
    try {
      await task.run()
    } catch (error) {
      logFailure(`${task.name} failed`, { error })
    }
  }
}

export class StartupAbortedError extends Error {
  constructor(taskName: string) {
    super(`${taskName} failed; startup stopped`)
    this.name = "StartupAbortedError"
  }
}

export async function runFatalTask(
  name: string,
  run: () => Promise<unknown>,
  logFailure: StartupFailureLogger,
): Promise<void> {
  try {
    await run()
  } catch (error) {
    const aborted = new StartupAbortedError(name)
    logFailure(aborted.message, { error })
    throw aborted
  }
}
