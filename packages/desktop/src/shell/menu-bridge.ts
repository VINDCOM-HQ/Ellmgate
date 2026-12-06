export function menuCommandBridge() {
  const target: { run?: (id: string) => void } = {}
  return {
    dispatch: (id: string) => target.run?.(id),
    attach: (run: (id: string) => void) => {
      target.run = run
    },
  }
}
