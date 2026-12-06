import { createComputed, type Accessor } from "solid-js"
import { createStore, reconcile } from "solid-js/store"

export function createStableList<T extends object>(source: Accessor<T[]>, key: keyof T & string): Accessor<T[]> {
  const [shown, setShown] = createStore<{ items: T[] }>({ items: [] })
  createComputed(() => setShown("items", reconcile(source(), { key })))
  return () => [...shown.items]
}
