import { ELLMGATE_ASCII_LOGO, ELLMGATE_APP_NAME } from "@vindcom/platform-core/schemas/branding"

export namespace BrandingLoader {
  export function getAppName(): string {
    return ELLMGATE_APP_NAME
  }

  export function getWindowTitle(): string {
    return ELLMGATE_APP_NAME
  }

  export function getAsciiLogo(): string {
    return ELLMGATE_ASCII_LOGO
  }
}
