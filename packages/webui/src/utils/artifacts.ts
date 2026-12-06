export type Artifact = { kind: "html" | "svg"; code: string }

const FENCE = /^```([a-zA-Z0-9]+)?[^\n]*\n([\s\S]*?)```/gm

export function extractArtifact(markdown: string): Artifact | null {
  if (!markdown) return null
  FENCE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = FENCE.exec(markdown)) !== null) {
    const lang = (m[1] ?? "").toLowerCase()
    const code = (m[2] ?? "").trim()
    if (!code) continue
    if (lang === "html" || lang === "htm") {
      return { kind: "html", code }
    }
    if (lang === "svg" || code.startsWith("<svg")) {
      return { kind: "svg", code }
    }
  }
  return null
}

export function artifactSrcDoc(artifact: Artifact): string {
  if (artifact.kind === "svg") {
    return `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;padding:8px;background:#fff}</style></head><body>${artifact.code}</body></html>`
  }
  if (/<html[\s>]/i.test(artifact.code)) return artifact.code
  return `<!doctype html><html><head><meta charset="utf-8"></head><body>${artifact.code}</body></html>`
}
