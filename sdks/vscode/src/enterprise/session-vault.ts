import type { TokenSet } from "./types"

export type SessionVault = {
  readonly keep: (tokens: TokenSet) => TokenSet
  readonly current: () => TokenSet | null
  readonly replace: (previous: TokenSet, next: TokenSet) => TokenSet | null
  readonly forget: () => TokenSet | null
}

export function createSessionVault(): SessionVault {
  const slot: { held: TokenSet | null } = { held: null }
  return {
    keep: (tokens) => {
      const kept = Object.freeze({ ...tokens })
      slot.held = kept
      return kept
    },
    current: () => slot.held,
    replace: (previous, next) => {
      if (slot.held !== previous) return null
      const kept = Object.freeze({ ...next })
      slot.held = kept
      return kept
    },
    forget: () => {
      const previous = slot.held
      slot.held = null
      return previous
    },
  }
}

export const processSessionVault: SessionVault = createSessionVault()

export const SESSION_REVOKE_BUDGET_MS = 3_000

export function settledWithin(work: () => Promise<unknown>, budgetMs: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, budgetMs)
    const finish = () => {
      clearTimeout(timer)
      resolve()
    }
    Promise.resolve().then(work).then(finish, finish)
  })
}

export type SessionEnd = {
  readonly vault: SessionVault
  readonly revoke: ((refreshToken: string) => Promise<unknown>) | null
  readonly budgetMs?: number
}

export async function endHeldSession(end: SessionEnd): Promise<TokenSet | null> {
  const ended = end.vault.forget()
  const refreshToken = ended?.refreshToken
  if (refreshToken && end.revoke) {
    const revoke = end.revoke
    await settledWithin(() => revoke(refreshToken), end.budgetMs ?? SESSION_REVOKE_BUDGET_MS)
  }
  return ended
}

export const LEGACY_SESSION_SECRET_KEY = "ellmgate.enterprise.tokens"
export const LEGACY_SESSION_TAG_KEY = "ellmgate.enterprise.sessionTag"

export type LegacySessionStore = {
  readonly secrets: { readonly delete: (key: string) => PromiseLike<void> }
  readonly globalState: { readonly update: (key: string, value: undefined) => PromiseLike<void> }
}

export async function removeLegacySavedSession(
  store: LegacySessionStore,
  onFailure: (step: "secret" | "tag", error: unknown) => void,
): Promise<void> {
  await Promise.resolve()
    .then(() => store.secrets.delete(LEGACY_SESSION_SECRET_KEY))
    .then(undefined, (error: unknown) => onFailure("secret", error))
  await Promise.resolve()
    .then(() => store.globalState.update(LEGACY_SESSION_TAG_KEY, undefined))
    .then(undefined, (error: unknown) => onFailure("tag", error))
}
