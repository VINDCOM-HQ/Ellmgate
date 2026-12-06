export interface ShareImage {
  readonly path: string
  readonly type: string
  readonly width: number
  readonly height: number
  readonly alt: string
  readonly version: string
}

export const SHARE_IMAGE: ShareImage = {
  path: "/og-image.png",
  type: "image/png",
  width: 1200,
  height: 630,
  alt: "The Ellmgate logo, a stylised E of three cyan and white bars, on a black background",
  version: "86e3afed2389",
}

export function shareImageUrl(site: URL | undefined): URL {
  const url = new URL(SHARE_IMAGE.path, site)
  url.searchParams.set("v", SHARE_IMAGE.version)
  return url
}

export interface BrandCopy {
  readonly master: string
  readonly site: string
}

export const BRANDING_MASTERS_DIR = "../admin-console/branding"

export const BRAND_COPIES: readonly BrandCopy[] = [
  { master: "app-icon-source.svg", site: "public/favicon.svg" },
  { master: "favicon.ico", site: "public/favicon.ico" },
  { master: "apple-touch-icon.png", site: "public/apple-touch-icon.png" },
  { master: "og-image.png", site: "public/og-image.png" },
  { master: "full-logo-light.svg", site: "public/brand/full-logo-light.svg" },
  { master: "logo-mark-collapsed.svg", site: "public/console/logo-mark-collapsed.svg" },
  { master: "text-logo-light.svg", site: "public/console/text-logo-light.svg" },
]
