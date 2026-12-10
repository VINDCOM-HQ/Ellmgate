export const MENTION_SEARCH_DELAY_MS = 150

export type Pause = (ms: number, signal: AbortSignal) => Promise<boolean>

export type LatestSearchOptions<T> = {
  delayMs: number
  search: (query: string, signal: AbortSignal) => Promise<readonly T[]>
  pause?: Pause
}

export type LatestSearch<T> = {
  run: (query: string) => Promise<readonly T[] | undefined>
  cancel: () => void
}

export const pauseFor: Pause = (ms, signal) =>
  new Promise<boolean>((resolve) => {
    if (signal.aborted) return resolve(false)
    const timer = setTimeout(() => resolve(true), ms)
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer)
        resolve(false)
      },
      { once: true },
    )
  })

export function createLatestSearch<T>(options: LatestSearchOptions<T>): LatestSearch<T> {
  const pause = options.pause ?? pauseFor
  const slot: { current?: AbortController } = {}

  const cancel = () => slot.current?.abort()

  const searchUnlessSuperseded = async (query: string, signal: AbortSignal) => {
    try {
      const found = await options.search(query, signal)
      return signal.aborted ? undefined : found
    } catch (error) {
      if (signal.aborted) return undefined
      throw error
    }
  }

  const run = async (query: string) => {
    cancel()
    const controller = new AbortController()
    slot.current = controller
    const waited = await pause(options.delayMs, controller.signal)
    if (!waited || controller.signal.aborted) return undefined
    return searchUnlessSuperseded(query, controller.signal)
  }

  return { run, cancel }
}
