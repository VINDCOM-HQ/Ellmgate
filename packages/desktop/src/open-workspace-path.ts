export type OpenWorkspacePathText = {
  title: () => string
  message: (file: string) => string
  outsideWorkspace: () => string
}

export type OpenWorkspacePathDeps = {
  confirm: (message: string, title: string) => Promise<boolean>
  open: (path: string, workspace: string) => Promise<unknown>
  text: OpenWorkspacePathText
}

function displayName(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "")
  const name = trimmed.split(/[\\/]/).pop()
  return name && name.length > 0 ? name : trimmed
}

export function createWorkspacePathOpener(deps: OpenWorkspacePathDeps) {
  return async (path: string, workspace?: string): Promise<void> => {
    if (!workspace) throw new Error(deps.text.outsideWorkspace())
    const accepted = await deps.confirm(deps.text.message(`${displayName(path)} (${path})`), deps.text.title())
    if (!accepted) return
    await deps.open(path, workspace)
  }
}
