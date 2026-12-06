import type { SignInState } from "./bindings"

export type AuthIdentity = Readonly<{
  email: string
  displayName: string | null
}>

export function identityOf(state: SignInState): AuthIdentity | null {
  const email = state.email?.trim()
  if (!email) return null
  const displayName = state.displayName?.trim()
  return { email, displayName: displayName ? displayName : null }
}

export function identityLabel(identity: AuthIdentity): string {
  return identity.displayName ?? identity.email
}

const firstLetter = (word: string | undefined) => (word ? ([...word][0] ?? "") : "")

export function identityInitials(identity: AuthIdentity): string {
  const source = identity.displayName ?? identity.email.split("@")[0] ?? ""
  const words = source.split(/[\s._-]+/).filter((word) => word.length > 0)
  const picked = words.length > 1 ? [words[0], words[words.length - 1]] : [words[0]]
  const initials = picked.map(firstLetter).join("").toLocaleUpperCase()
  return initials || "?"
}
