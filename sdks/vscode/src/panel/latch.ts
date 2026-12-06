export type Latch<T> = { readonly ready: Promise<T>; readonly settle: (value: T) => void }

export function latch<T>(): Latch<T> {
  const resolver: { settle: (value: T) => void } = { settle: () => undefined }
  const ready = new Promise<T>((resolve) => {
    resolver.settle = resolve
  })
  return { ready, settle: (value: T) => resolver.settle(value) }
}
