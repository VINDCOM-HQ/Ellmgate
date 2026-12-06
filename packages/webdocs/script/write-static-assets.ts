import { fileURLToPath } from "node:url"
import { runStaticAssetsCommand } from "@vindcom/platform-core/web/static-assets"
import { docsCspSources } from "./csp"
import { DOCS_SECURITY_TXT, writeSecurityTxt } from "./security-txt"

const argv = process.argv.slice(2)
const assetsExitCode = runStaticAssetsCommand(argv, {
  cspSources: docsCspSources,
  notices: fileURLToPath(new URL("../THIRD_PARTY_NOTICES.txt", import.meta.url)),
})

function writeDocsSecurityTxt(distDir: string | undefined): number {
  try {
    if (!distDir) throw new Error("Usage: write-static-assets <dist directory>")
    const target = writeSecurityTxt(distDir, DOCS_SECURITY_TXT, new Date())
    process.stdout.write(`security.txt written to ${target}\n`)
    return 0
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    return 1
  }
}

process.exitCode = assetsExitCode === 0 ? writeDocsSecurityTxt(argv[0]) : assetsExitCode
