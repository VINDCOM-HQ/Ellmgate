import { mkdir, readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import { INSTALLER_ASSETS, LINUX_ICON_SIZES, linuxIconPath, repoPath } from "./installer/assets"
import { licenceText } from "./installer/licence-text"
import { linuxIcon, macBackground, wixBanner, wixDialog } from "./installer/render"

type Output = { readonly target: string; readonly bytes: () => Promise<Buffer | string> }

const OUTPUTS: readonly Output[] = [
  { target: INSTALLER_ASSETS.wixBanner, bytes: wixBanner },
  { target: INSTALLER_ASSETS.wixDialog, bytes: wixDialog },
  { target: INSTALLER_ASSETS.licence, bytes: async () => licenceText(await readFile(repoPath("licence.md"), "utf8")) },
  { target: INSTALLER_ASSETS.macBackground, bytes: () => macBackground("light", 1) },
  { target: INSTALLER_ASSETS.macBackground2x, bytes: () => macBackground("light", 2) },
  { target: INSTALLER_ASSETS.macBackgroundDark, bytes: () => macBackground("dark", 1) },
  { target: INSTALLER_ASSETS.macBackgroundDark2x, bytes: () => macBackground("dark", 2) },
  ...LINUX_ICON_SIZES.map((size) => ({ target: linuxIconPath(size), bytes: () => linuxIcon(size) })),
]

async function write(output: Output): Promise<string> {
  const destination = repoPath(output.target)
  await mkdir(path.dirname(destination), { recursive: true })
  await writeFile(destination, await output.bytes())
  return output.target
}

async function main(): Promise<void> {
  const written = await Promise.all(OUTPUTS.map(write))
  process.stdout.write(`${written.map((target) => `wrote ${target}`).join("\n")}\n`)
}

await main().catch((error: unknown) => {
  process.stderr.write(`generate-installer-assets: ${error instanceof Error ? error.message : String(error)}\n`)
  process.exit(1)
})
