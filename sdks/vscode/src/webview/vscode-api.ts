import type { WebviewToHostMessage } from "../panel/protocol"

interface VsCodeApi {
  postMessage(message: WebviewToHostMessage): void
  getState<T>(): T | undefined
  setState<T>(state: T): void
}

declare function acquireVsCodeApi(): VsCodeApi

const api = acquireVsCodeApi()

export function post(message: WebviewToHostMessage): void {
  api.postMessage(message)
}
