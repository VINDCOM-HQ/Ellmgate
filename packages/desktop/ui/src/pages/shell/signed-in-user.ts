import { createMemo, createSignal, onCleanup, onMount, type Accessor } from "solid-js"

export type SignedInUser = { email: string; displayName: string }

export const ENTERPRISE_USER_EVENT = "ellmgate:enterprise-user"
export const SIGN_OUT_EVENT = "ellmgate:sign-out"

type UserHolder = { __ellmgateEnterpriseUser?: SignedInUser }

export const readHandedOffUser = (host: UserHolder = globalThis as UserHolder): SignedInUser | null =>
  host.__ellmgateEnterpriseUser ?? null

export function toSignedInUser(value: Partial<SignedInUser> | null | undefined): SignedInUser | null {
  if (!value?.email && !value?.displayName) return null
  return { email: value.email ?? "", displayName: value.displayName ?? "" }
}

export function initialsFor(user: SignedInUser | null) {
  const source = (user?.displayName || user?.email || "").trim()
  if (!source) return ""
  const words = source.split(/[\s._@-]+/).filter(Boolean)
  const letters =
    words.length >= 2
      ? words
          .slice(0, 2)
          .map((word) => word[0] ?? "")
          .join("")
      : source.slice(0, 2)
  return letters.toUpperCase()
}

export function useSignedInUser(fromContext: Accessor<Partial<SignedInUser> | undefined>) {
  const [handedOff, setHandedOff] = createSignal<SignedInUser | null>(readHandedOffUser())
  onMount(() => {
    const receive = (event: Event) => {
      const next = toSignedInUser((event as CustomEvent<Partial<SignedInUser> | undefined>).detail)
      if (next) setHandedOff(next)
    }
    globalThis.addEventListener(ENTERPRISE_USER_EVENT, receive)
    onCleanup(() => globalThis.removeEventListener(ENTERPRISE_USER_EVENT, receive))
  })
  const user = createMemo(() => toSignedInUser(fromContext()) ?? handedOff())
  const initials = createMemo(() => initialsFor(user()))
  return { user, initials }
}

export const requestSignOut = () => globalThis.dispatchEvent(new CustomEvent(SIGN_OUT_EVENT))
