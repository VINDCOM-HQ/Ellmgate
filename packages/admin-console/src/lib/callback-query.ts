export const CALLBACK_QUERY_PATHS: ReadonlySet<string> = new Set(["/account/discord-callback"])

export type CallbackLocation = { readonly pathname: string; readonly search: string }

export type CallbackHistory = { replaceState: (data: null, unused: string, url: string) => void }

export function stripCallbackQuery(location: CallbackLocation, history: CallbackHistory): boolean {
  if (!CALLBACK_QUERY_PATHS.has(location.pathname) || location.search === "") return false
  history.replaceState(null, "", location.pathname)
  return true
}
