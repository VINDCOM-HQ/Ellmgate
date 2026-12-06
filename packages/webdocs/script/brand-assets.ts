export interface BrandCopy {
  readonly master: string
  readonly site: string
}

export const BRANDING_MASTERS_DIR = "../admin-console/branding"

export const BRAND_COPIES: readonly BrandCopy[] = [
  { master: "app-icon-source.svg", site: "public/favicon.svg" },
  { master: "favicon.ico", site: "public/favicon.ico" },
  { master: "apple-touch-icon.png", site: "public/apple-touch-icon.png" },
  { master: "og-image.png", site: "public/social-share.png" },
  { master: "logo-dark.svg", site: "src/assets/logo-light.svg" },
  { master: "logo-light.svg", site: "src/assets/logo-dark.svg" },
]
