import { onCleanup, onMount } from "solid-js"
import { applyAppearance, readAppearance, resolveMode, type AppearanceTarget } from "@ellmgate-ai/ui/theme/appearance"

type Environment = Readonly<{
  root: AppearanceTarget
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem"> | undefined
  prefersDark: () => boolean
}>

export function darkenForSignIn(environment: Environment): () => void {
  const saved = readAppearance(environment.storage)
  applyAppearance(environment.root, "dark", saved.palette)
  return () => applyAppearance(environment.root, resolveMode(saved.scheme, environment.prefersDark()), saved.palette)
}

function browserStorage(): Storage | undefined {
  try {
    return globalThis.localStorage
  } catch {
    return undefined
  }
}

export function useSignInAppearance(): void {
  onMount(() => {
    const restore = darkenForSignIn({
      root: document.documentElement,
      storage: browserStorage(),
      prefersDark: () => globalThis.matchMedia("(prefers-color-scheme: dark)").matches,
    })
    onCleanup(restore)
  })
}
