import { AsyncLocalStorage } from "node:async_hooks"
import { setLogContextStorage, type LogContext } from "./structured-logger-core"

const asyncContextStorage = new AsyncLocalStorage<LogContext>()

setLogContextStorage({
  getStore: () => asyncContextStorage.getStore(),
  run: (store, fn) => asyncContextStorage.run(store, fn),
})

export * from "./structured-logger-core"
