export async function readStableWork<T>(
  isCurrent: () => boolean,
  revision: () => number,
  load: () => Promise<T>,
): Promise<T | undefined> {
  while (isCurrent()) {
    const before = revision()
    const snapshot = await load()
    if (isCurrent() && revision() === before) return snapshot
  }
  return undefined
}
