import type { CspDirectives } from "@vindcom/platform-core/web/csp"

export const docsCspSources: CspDirectives = {
  "script-src": ["'wasm-unsafe-eval'"],
  "img-src": ["data:"],
  "worker-src": ["'self'"],
}
