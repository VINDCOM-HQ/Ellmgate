import z from "zod"
import { ENGINE_API_REVISION, ENGINE_API_VERSION, PRODUCT_VERSION } from "@ellmgate-ai/sdk/contract"
import { CLIENT_HEADER } from "@ellmgate-ai/sdk/handshake"

export namespace HouseClient {
  export const HEADER = CLIENT_HEADER

  export const Component = z.enum([
    "tui",
    "desktop",
    "vscode",
    "webui",
    "bot",
    "engine",
    "gateway",
    "console",
    "courier",
  ])
  export type Component = z.infer<typeof Component>
  export const ADMIN_CONSOLE: Component = Component.enum.console

  const Version = z
    .string()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z0-9.+-]+$/)

  export function header(component: Component, version: string): string {
    return `${Component.parse(component)}/${Version.parse(version)}; api=${ENGINE_API_VERSION}; rev=${ENGINE_API_REVISION}`
  }

  export function current(component: Component): string {
    return header(component, PRODUCT_VERSION)
  }
}
