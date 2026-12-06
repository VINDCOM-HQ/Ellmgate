export namespace ResetPasswordPanelModel {
  export const SHOWN_FOR_MS = 2 * 60 * 1000
  export const CLIPBOARD_CLEAR_MS = 60 * 1000

  export type RevocationFlags = {
    readonly sessionRevocationFailed?: boolean
    readonly refreshTokenRevocationFailed?: boolean
  }

  export type ClipboardAccess = {
    readonly readText: () => Promise<string>
    readonly writeText: (value: string) => Promise<void>
  }

  export function revocationIncomplete(flags: RevocationFlags): boolean {
    return flags.sessionRevocationFailed === true || flags.refreshTokenRevocationFailed === true
  }

  export function toastMessage(displayName: string, flags: RevocationFlags): string {
    if (revocationIncomplete(flags)) {
      return `Password reset for ${displayName}. Their old credentials no longer work, but some sessions could not be ended immediately.`
    }
    return `Password reset for ${displayName}. They have been signed out everywhere.`
  }

  export async function clearClipboardIfUnchanged(clipboard: ClipboardAccess, value: string): Promise<void> {
    try {
      if ((await clipboard.readText()) === value) await clipboard.writeText("")
    } catch {
      return
    }
  }
}
