import type { ShadowAiSbom } from "@vindcom/platform-core/enterprise-contracts/shadow-ai"

const SAFE_FILENAME = /^[A-Za-z0-9._-]{1,128}$/
const FALLBACK_FILENAME = "shadow-ai-sbom.cdx.json"

export function sbomDownload(sbom: ShadowAiSbom): Response {
  const filename = SAFE_FILENAME.test(sbom.filename) ? sbom.filename : FALLBACK_FILENAME
  return new Response(JSON.stringify(sbom.document, null, 2), {
    status: 200,
    headers: {
      "Content-Type": "application/vnd.cyclonedx+json; version=1.6",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  })
}
