import { artifactSrcDoc, type Artifact } from "@/utils/artifacts"

export const ARTIFACT_SANDBOX = "allow-scripts"

const BASE_DIRECTIVES = [
  "default-src 'none'",
  "img-src data: blob:",
  "media-src data: blob:",
  "font-src data:",
  "style-src 'unsafe-inline'",
  "connect-src 'none'",
  "form-action 'none'",
  "frame-src 'none'",
  "child-src 'none'",
  "worker-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
] as const

const META_REFRESH = /<meta\b[^>]*http-equiv\s*=\s*["']?refresh["']?[^>]*>/gi
const HTML_OPEN = /<html\b[^>]*>/i
const DOCTYPE = /^\s*<!doctype[^>]*>/i

export function sandboxAllowsSameOrigin(sandbox: string): boolean {
  return sandbox.split(/\s+/).includes("allow-same-origin")
}

export function artifactCsp(sandbox: string): string {
  const scripts = sandboxAllowsSameOrigin(sandbox) ? "script-src 'none'" : "script-src 'unsafe-inline'"
  return [...BASE_DIRECTIVES, scripts].join("; ")
}

function cspMeta(sandbox: string): string {
  return `<meta http-equiv="Content-Security-Policy" content="${artifactCsp(sandbox)}">`
}

export function withArtifactCsp(document: string, sandbox: string): string {
  const meta = cspMeta(sandbox)
  const cleaned = document.replace(META_REFRESH, "")
  const html = HTML_OPEN.exec(cleaned)
  if (html) {
    const at = html.index + html[0].length
    return `${cleaned.slice(0, at)}${meta}${cleaned.slice(at)}`
  }
  const doctype = DOCTYPE.exec(cleaned)
  if (doctype) return `${doctype[0]}${meta}${cleaned.slice(doctype[0].length)}`
  return `${meta}${cleaned}`
}

export function artifactPreviewSrcDoc(artifact: Artifact, sandbox: string = ARTIFACT_SANDBOX): string {
  return withArtifactCsp(artifactSrcDoc(artifact), sandbox)
}
