type QueueInput = {
  paused: () => boolean
  bootstrap: () => Promise<void>
  bootstrapInstance: (directory: string) => Promise<void> | void
  directories: () => readonly string[]
}

const BATCH_SIZE = 2

const yieldToEventLoop = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

function takeBatch(pending: Set<string>, size: number) {
  const batch = [...pending].slice(0, size)
  for (const directory of batch) pending.delete(directory)
  return batch
}

export function createRefreshQueue(input: QueueInput) {
  const pending = new Set<string>()
  const state = { globalDue: false, draining: false, handle: undefined as ReturnType<typeof setTimeout> | undefined }

  const hasWork = () => state.globalDue || pending.size > 0

  const wake = () => {
    if (input.paused() || state.handle) return
    state.handle = setTimeout(() => {
      state.handle = undefined
      void drain()
    }, 0)
  }

  const step = async () => {
    if (state.globalDue) {
      state.globalDue = false
      await input.bootstrap()
      return true
    }
    const batch = takeBatch(pending, BATCH_SIZE)
    if (batch.length === 0) return false
    await Promise.all(batch.map((directory) => input.bootstrapInstance(directory)))
    return true
  }

  const drain = async () => {
    if (state.draining) return
    state.draining = true
    try {
      while (!input.paused() && (await step())) await yieldToEventLoop()
    } finally {
      state.draining = false
      if (hasWork()) wake()
    }
  }

  return {
    push(directory: string) {
      if (!directory) return
      pending.add(directory)
      wake()
    },
    refresh() {
      state.globalDue = true
      input
        .directories()
        .filter(Boolean)
        .forEach((directory) => pending.add(directory))
      wake()
    },
    clear(directory: string) {
      pending.delete(directory)
    },
    dispose() {
      if (state.handle) clearTimeout(state.handle)
      state.handle = undefined
    },
  }
}
