import { createSignal } from "solid-js"

const [locked, setLocked] = createSignal(false)

export const authLocked = locked

export function setAuthLocked(value: boolean): void {
  setLocked(value)
}
