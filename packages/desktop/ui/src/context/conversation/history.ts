export function historyKey(directory: string, sessionId: string) {
  return `${directory}\n${sessionId}`
}

export function joinDirectoryPath(root: string, path: string) {
  return `${root}/${path}`.replace("//", "/")
}

export function createInflight() {
  const running = new Map<string, Promise<void>>()
  return function share(key: string, start: () => Promise<void>) {
    const existing = running.get(key)
    if (existing) return existing
    const task = start().finally(() => running.delete(key))
    running.set(key, task)
    return task
  }
}
