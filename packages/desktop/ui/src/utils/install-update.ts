type UpdatePlatform = {
  update?: (approvedVersion: string) => Promise<boolean>
  restart: () => Promise<void>
}

export async function installAndRestart(platform: UpdatePlatform, approvedVersion: string): Promise<boolean> {
  try {
    if (!(await platform.update?.(approvedVersion))) return false
    await platform.restart()
    return true
  } catch {
    return false
  }
}
