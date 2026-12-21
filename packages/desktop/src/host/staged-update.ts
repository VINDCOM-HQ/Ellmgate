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
  let ready: InstallableUpdate | undefined
  let checking: Promise<UpdateLookup> | undefined
  let installing = false

  const checkUpdate = async (): Promise<UpdateLookup> => {
    if (!deps.enabled) return { updateAvailable: false, managed: true }
    if (installing) return { updateAvailable: false }
    if (checking) return checking

    ready = undefined
    checking = (async () => {
      const found = await deps.find().catch((reason: unknown) => {
        throw failure(reason, "Could not look for updates")
      })
      if (!found) return { updateAvailable: false }
      await found.download().catch((reason: unknown) => {
        throw failure(reason, "Could not download the update")
      })
      ready = found
      return { updateAvailable: true, version: found.version }
    })()

    try {
      return await checking
    } finally {
      checking = undefined
    }
  }

  const update = async (approvedVersion: string): Promise<boolean> => {
    if (!deps.enabled || installing || !ready || ready.version !== approvedVersion) return false
    const staged = ready
    ready = undefined
    installing = true
    try {
      await deps.beforeInstall()
      await staged.install().catch((reason: unknown) => {
        throw failure(reason, "Could not install the update")
      })
      return true
    } finally {
      installing = false
    }
  }

  return { checkUpdate, update }
}
