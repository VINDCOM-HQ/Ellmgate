import z from "zod"
import type { IpcErrorCode as GeneratedIpcErrorCode } from "./bindings"

export const IPC_ERROR_CODES = [
  "invalid_request",
  "engine_unavailable",
  "engine_not_local",
  "reply_too_large",
  "path_outside_workspace",
  "file_not_found",
  "open_failed",
  "log_unavailable",
  "audit_unavailable",
  "settings_unavailable",
  "sandbox_unavailable",
  "autostart_unavailable",
  "window_unavailable",
  "preview_address_invalid",
  "preview_unavailable",
  "terminal_unavailable",
  "terminal_restricted",
] as const satisfies readonly GeneratedIpcErrorCode[]

export const IpcErrorCode = z.enum(IPC_ERROR_CODES)

export type IpcErrorCode = z.infer<typeof IpcErrorCode>

export const IpcError = z.object({ code: IpcErrorCode, message: z.string().min(1).max(500) }).strict()

export type IpcError = z.infer<typeof IpcError>

const UNKNOWN_MESSAGE = "The desktop app could not complete the request."

export class IpcFailure extends Error {
  constructor(
    readonly code: IpcErrorCode | "unknown",
    message: string,
  ) {
    super(message)
    this.name = "IpcFailure"
  }
}

export function ipcFailure(thrown: unknown): IpcFailure {
  const parsed = IpcError.safeParse(thrown)
  return parsed.success
    ? new IpcFailure(parsed.data.code, parsed.data.message)
    : new IpcFailure("unknown", UNKNOWN_MESSAGE)
}

export async function invokeChecked<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call()
  } catch (thrown) {
    throw ipcFailure(thrown)
  }
}

export function engineStartFailure(thrown: unknown): thrown is IpcFailure {
  return thrown instanceof IpcFailure && thrown.code === "engine_unavailable"
}
