export function createLatestRequest() {
  let controller: AbortController | undefined
  return {
    async run<T>(
      load: (signal: AbortSignal) => Promise<T>,
    ): Promise<{ status: "success"; value: T } | { status: "error" } | { status: "superseded" }> {
      controller?.abort()
      const current = new AbortController()
      controller = current
      try {
        const value = await load(current.signal)
        if (current.signal.aborted) return { status: "superseded" }
        return { status: "success", value }
      } catch {
        return { status: current.signal.aborted ? "superseded" : "error" }
      }
    },
    cancel() {
      controller?.abort()
    },
  }
}
