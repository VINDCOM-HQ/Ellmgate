import { fileURLToPath } from "node:url"
import { runStaticAssetsCommand } from "@vindcom/platform-core/web/static-assets"
import { DOCS_URL } from "../src/data/nav-items"
import { SITEMAP_PATH, SITE_URL } from "../src/data/site"
import { websiteCspSources } from "../src/lib/csp"
import { WEBSITE_SECURITY_TXT, writeSecurityTxt } from "../src/lib/security-txt"
import { writeSitemapFiles } from "../src/lib/sitemap"

const argv = process.argv.slice(2)
const assetsExitCode = runStaticAssetsCommand(argv, {
  cspSources: websiteCspSources,
  redirects: [`/docs ${DOCS_URL}/ 301`, `/docs/* ${DOCS_URL}/:splat 301`],
  notices: fileURLToPath(new URL("../THIRD_PARTY_NOTICES.txt", import.meta.url)),
})

function writeWebsiteFiles(distDir: string | undefined): number {
  try {
    if (!distDir) throw new Error("Usage: write-static-assets <dist directory>")
    const target = writeSecurityTxt(distDir, WEBSITE_SECURITY_TXT, new Date())
    process.stdout.write(`security.txt written to ${target}\n`)
    const sitemap = writeSitemapFiles(distDir, SITE_URL, SITEMAP_PATH)
    process.stdout.write(`sitemap.xml and robots.txt written with ${sitemap.urls.length} pages\n`)
    return 0
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    return 1
  }
}

process.exitCode = assetsExitCode === 0 ? writeWebsiteFiles(argv[0]) : assetsExitCode
