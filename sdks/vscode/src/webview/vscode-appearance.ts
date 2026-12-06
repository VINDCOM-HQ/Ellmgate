import { applyAppearance, type Mode, type Palette } from "../../../../packages/ui/src/theme/appearance"

export type VscodeAppearance = { readonly mode: Mode; readonly palette: Palette }

export type AppearanceSync = { readonly setSigningIn: (signingIn: boolean) => void; readonly dispose: () => void }

export function vscodeAppearance(bodyClasses: readonly string[], signingIn = false): VscodeAppearance {
  const has = (name: string) => bodyClasses.includes(name)
  const contrast = has("vscode-high-contrast") || has("vscode-high-contrast-light")
  const dark = signingIn || has("vscode-dark") || (has("vscode-high-contrast") && !has("vscode-high-contrast-light"))
  return { mode: dark ? "dark" : "light", palette: contrast ? "contrast" : "dusk" }
}

export function syncVscodeAppearance(doc: Document): AppearanceSync {
  const state = { signingIn: false }
  const apply = () => {
    const { mode, palette } = vscodeAppearance([...doc.body.classList], state.signingIn)
    applyAppearance(doc.documentElement, mode, palette)
  }
  apply()
  const observer = new MutationObserver(apply)
  observer.observe(doc.body, { attributes: true, attributeFilter: ["class"] })
  return {
    setSigningIn: (signingIn) => {
      if (state.signingIn === signingIn) return
      state.signingIn = signingIn
      apply()
    },
    dispose: () => observer.disconnect(),
  }
}
