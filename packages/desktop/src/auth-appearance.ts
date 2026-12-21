import { onCleanup, onMount } from "solid-js"
import {
  applyAppearance,
  applyTheme,
  readAppearance,
  resolveTheme,
  themeParts,
  type AppearanceTarget,
} from "@ellmgate-ai/ui/theme/appearance"

type Environment = Readonly<{
  root: AppearanceTarget
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem"> | undefined
  prefersDark: () => boolean
}>

export function darkenForSignIn(environment: Environment): () => void {
  const saved = readAppearance(environment.storage)
  const shown = () => resolveTheme(saved, environment.prefersDark())
  applyAppearance(environment.root, "dark", themeParts(shown()).palette)
  return () => applyTheme(environment.root, shown())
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
