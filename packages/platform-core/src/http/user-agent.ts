import { PRODUCT_VERSION } from "@ellmgate-ai/sdk/contract"

export namespace UserAgent {
  export const PRODUCT = "Ellmgate"
  export const UNKNOWN_VERSION = "unknown"
  export const CURRENT_VERSION: string = PRODUCT_VERSION

  const COMPONENT = /^[A-Za-z][A-Za-z0-9-]{0,39}$/
  const VERSION = /^[0-9A-Za-z.+-]{1,64}$/

  export function of(component: string, version: string): string {
    if (!COMPONENT.test(component)) throw new Error("A User-Agent component must be a short header token")
    const shown = VERSION.test(version) ? version : UNKNOWN_VERSION
    return `${PRODUCT}-${component}/${shown}`
  }

  export function current(component: string): string {
    return of(component, PRODUCT_VERSION)
  }
}
