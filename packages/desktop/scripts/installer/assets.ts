import path from "node:path"

export const REPO_ROOT = path.resolve(import.meta.dir, "../../../..")

export const DEEP_NAVY = "#07111F"
export const WHITE = "#FFFFFF"

export const WIX_BANNER = { width: 493, height: 58 } as const
export const WIX_DIALOG = { width: 493, height: 312, panelWidth: 164 } as const
export const MAC_BACKGROUND = { width: 620, height: 418 } as const
export const LINUX_ICON_SIZES = [16, 48] as const

export const BRAND_SOURCES = {
  appIcon: "packages/admin-console/branding/app-icon-source.svg",
  dockIcon: "assets/brand/ellmgate-app-icon-logo.svg",
  markOnDark: "packages/admin-console/branding/logo-light.svg",
  wordmarkOnDark: "packages/admin-console/branding/text-logo-light.svg",
  fullLogoOnLight: "packages/admin-console/branding/full-logo-dark.svg",
  fullLogoOnDark: "packages/admin-console/branding/full-logo-light.svg",
  vindcomOnDark: "assets/brand/vindcom-transparent.svg",
} as const

export const INSTALLER_ASSETS = {
  wixBanner: "packages/desktop/src-tauri/installer/wix-banner.bmp",
  wixDialog: "packages/desktop/src-tauri/installer/wix-dialog.bmp",
  licence: "packages/desktop/src-tauri/installer/licence.txt",
  macBackground: "packaging/macos/resources/background.png",
  macBackground2x: "packaging/macos/resources/background@2x.png",
  macBackgroundDark: "packaging/macos/resources/background-darkAqua.png",
  macBackgroundDark2x: "packaging/macos/resources/background-darkAqua@2x.png",
} as const

export function linuxIconPath(size: number): string {
  return `packaging/linux/icons/${size}x${size}.png`
}

export function repoPath(relative: string): string {
  return path.join(REPO_ROOT, relative)
}
