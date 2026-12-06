import { error } from "@sveltejs/kit"
import type { Component } from "svelte"
import type {
  ConsoleViewModule,
  ConsoleViewPropsMap,
  ConsoleViewRegistry,
} from "@vindcom/platform-core/enterprise-contracts/console-views"

export type ViewLoader<M extends ConsoleViewPropsMap> = <K extends keyof M & string>(
  key: K,
) => Promise<Component<M[K]> | null>

export type ViewRegistryImporter<M extends ConsoleViewPropsMap> = () => Promise<Partial<ConsoleViewRegistry<M>>>

export const ENTERPRISE_VIEW_LOAD_FAILED_STATUS = 503

export const ENTERPRISE_VIEW_LOAD_FAILED_MESSAGE = "This page could not be loaded. Reload the page to try again."

function componentOf<P extends Record<string, unknown>>(module: ConsoleViewModule<P> | undefined): Component<P> | null {
  return typeof module?.default === "function" ? module.default : null
}

export function createEnterpriseViewLoader<M extends ConsoleViewPropsMap>(
  importer: ViewRegistryImporter<M>,
): ViewLoader<M> {
  let pending: Promise<Partial<ConsoleViewRegistry<M>>> | null = null

  const registry = (): Promise<Partial<ConsoleViewRegistry<M>>> => {
    if (pending === null) {
      pending = importer().catch((cause: unknown) => {
        pending = null
        throw cause
      })
    }
    return pending
  }

  const entryFor = async <K extends keyof M & string>(key: K) => {
    try {
      return (await registry())[key]
    } catch {
      return undefined
    }
  }

  return async (key) => {
    const entry = await entryFor(key)
    if (!entry) return null
    try {
      return componentOf(await entry())
    } catch {
      error(ENTERPRISE_VIEW_LOAD_FAILED_STATUS, ENTERPRISE_VIEW_LOAD_FAILED_MESSAGE)
    }
  }
}
