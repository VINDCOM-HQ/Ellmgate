export namespace WebviewStall {
  export const TROUBLESHOOTING_URL = "https://docs.ellmgate.ai/vscode/troubleshooting/#the-chat-stays-blank"

  export const LOG_LINE =
    "The Ellmgate chat did not load: VS Code did not start its webview within 20 seconds. Reload the window. If it stays blank, close every VS Code window and clear VS Code's Service Worker cache folder."

  export const MESSAGE =
    "The Ellmgate chat did not load because VS Code could not start its webview. Reload the window. If it stays blank, close every VS Code window, clear VS Code's Service Worker cache folder and start VS Code again."

  export const SIGN_IN = "Sign In"
  export const RELOAD = "Reload Window"
  export const HOW_TO_FIX = "How to Fix"

  export type Action = typeof SIGN_IN | typeof RELOAD | typeof HOW_TO_FIX

  export type Deps = {
    readonly signInPending: () => boolean
    readonly show: (message: string, ...actions: Action[]) => PromiseLike<Action | undefined>
    readonly signIn: () => Promise<void>
    readonly reload: () => Promise<void>
    readonly openGuide: (url: string) => Promise<void>
  }

  export function actions(signInPending: boolean): Action[] {
    return signInPending ? [SIGN_IN, RELOAD, HOW_TO_FIX] : [RELOAD, HOW_TO_FIX]
  }

  export async function notify(deps: Deps): Promise<Action | undefined> {
    const chosen = await deps.show(MESSAGE, ...actions(deps.signInPending()))
    if (chosen === SIGN_IN) await deps.signIn()
    if (chosen === RELOAD) await deps.reload()
    if (chosen === HOW_TO_FIX) await deps.openGuide(TROUBLESHOOTING_URL)
    return chosen
  }
}
