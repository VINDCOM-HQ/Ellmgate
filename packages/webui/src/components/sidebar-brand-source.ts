export type SidebarBrandSource =
  | { readonly kind: "custom"; readonly src: string }
  | { readonly kind: "wordmark"; readonly mark: string; readonly text: string }

export const SIDEBAR_MARK_SRC = "/assets/branding/logo-mark-collapsed.svg"

export function sidebarBrandSource(customLogo: string | null | undefined, theme: "light" | "dark"): SidebarBrandSource {
  const custom = typeof customLogo === "string" ? customLogo.trim() : ""
  if (custom.length > 0) return { kind: "custom", src: custom }
  const text = theme === "light" ? "/assets/branding/text-logo-dark.svg" : "/assets/branding/text-logo-light.svg"
  return { kind: "wordmark", mark: SIDEBAR_MARK_SRC, text }
}
