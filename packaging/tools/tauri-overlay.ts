import type { WixFragments } from "./msi-edition"
import { macosBundleVersion, msiVersion } from "./versions"

export type TauriOverlay = {
  readonly version: string
  readonly bundle: {
    readonly windows: { readonly wix: { readonly version: string } & Partial<WixFragments> }
    readonly macOS: { readonly bundleVersion: string }
  }
}

export function tauriOverlay(version: string, fragments?: WixFragments): TauriOverlay {
  return {
    version,
    bundle: {
      windows: { wix: { version: msiVersion(version), ...fragments } },
      macOS: { bundleVersion: macosBundleVersion(version) },
    },
  }
}
