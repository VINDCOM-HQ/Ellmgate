export type InstallableUpdate = {
  version: string
  download: () => Promise<unknown>
  install: () => Promise<unknown>
}

export type UpdateFlowDeps = {
  enabled: boolean
  find: () => Promise<InstallableUpdate | null>
  beforeInstall: () => Promise<void>
}

export type UpdateLookup = { updateAvailable: boolean; version?: string; managed?: boolean }

function failure(reason: unknown, fallback: string): Error {
  return reason instanceof Error ? reason : new Error(fallback)
}

export function stagedUpdateFlow(deps: UpdateFlowDeps) {
  const held: { ready?: InstallableUpdate } = {}

  const checkUpdate = async (): Promise<UpdateLookup> => {
    if (!deps.enabled) return { updateAvailable: false, managed: true }
    const found = await deps.find().catch((reason: unknown) => {
      throw failure(reason, "Could not look for updates")
    })
    if (!found) return { updateAvailable: false }
    await found.download().catch((reason: unknown) => {
      throw failure(reason, "Could not download the update")
    })
    held.ready = found
    return { updateAvailable: true, version: found.version }
  }

  const update = async (): Promise<void> => {
    const ready = held.ready
    if (!deps.enabled || !ready) return
    await deps.beforeInstall()
    await ready.install().catch(() => undefined)
  }

  return { checkUpdate, update }
}
