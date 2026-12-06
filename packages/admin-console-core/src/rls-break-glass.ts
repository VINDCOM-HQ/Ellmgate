import { AsyncLocalStorage } from "node:async_hooks"

type BreakGlassScope = {
  active: boolean
}

const breakGlassStorage = new AsyncLocalStorage<BreakGlassScope>()

export function runWithBreakGlass<T>(active: boolean, fn: () => T): T {
  return breakGlassStorage.run({ active }, fn)
}

export function isBreakGlassActive(): boolean {
  return breakGlassStorage.getStore()?.active === true
}
